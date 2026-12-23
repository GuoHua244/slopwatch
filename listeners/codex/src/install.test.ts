import { describe, expect, test } from "bun:test";
import {
  defaultHookScriptPath,
  isOurEntry,
  mergeHookConfig,
  removeHookConfig,
  slopwatchHookCommand,
} from "./install";

const scriptPath = defaultHookScriptPath();
const command = slopwatchHookCommand({
  bunPath: "C:\\Tools\\bun.exe",
  hookScriptPath: scriptPath,
  shell: "powershell",
});

describe("codex install mergeHookConfig", () => {
  test("creates the five events with our entries", () => {
    const merged = mergeHookConfig(undefined, command, scriptPath);
    const hooks = merged.hooks as Record<string, unknown>;
    for (const event of [
      "SessionStart",
      "UserPromptSubmit",
      "PostToolUse",
      "Stop",
      "SessionEnd",
    ]) {
      const entries = hooks[event] as {
        matcher?: string;
        hooks: { command: string; timeout: number; statusMessage?: string }[];
      }[];
      expect(entries.length).toBe(1);
      expect(entries[0]!.matcher).toBe("");
      // PowerShell form: the call operator leads, the path is single-quoted
      const cmd = entries[0]!.hooks[0]!.command;
      expect(cmd.startsWith("& '")).toBe(true);
      expect(cmd).toContain(`'${scriptPath}'`);
      expect(entries[0]!.hooks[0]!.statusMessage).toBe("slopwatch capture");
    }
    // codex clamps SessionEnd hooks to 3s — our entry stays inside the clamp
    const endEntry = (
      hooks.SessionEnd as {
        hooks: { timeout: number }[];
      }[]
    )[0]!.hooks[0]!;
    expect(endEntry.timeout).toBe(3);
    const startEntry = (
      hooks.SessionStart as {
        hooks: { timeout: number }[];
      }[]
    )[0]!.hooks[0]!;
    expect(startEntry.timeout).toBe(10);
  });

  test("is idempotent — re-running replaces instead of duplicating", () => {
    const once = mergeHookConfig(undefined, command, scriptPath);
    const twice = mergeHookConfig(once, command, scriptPath);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });

  test("preserves unrelated keys, events, and hooks", () => {
    const existing = {
      model_reasoning_effort: "high",
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: "powershell -File C:\\other\\hook.ps1",
              },
            ],
          },
        ],
      },
    };
    const merged = mergeHookConfig(existing, command, scriptPath);
    expect(merged.model_reasoning_effort).toBe("high");
    const hooks = merged.hooks as Record<string, unknown[]>;
    expect((hooks.PreToolUse as unknown[]).length).toBe(1); // untouched
    expect(Object.keys(hooks).sort()).toEqual([
      "PostToolUse",
      "PreToolUse",
      "SessionEnd",
      "SessionStart",
      "Stop",
      "UserPromptSubmit",
    ]);
  });

  test("re-installing over the pre-PowerShell form replaces it", () => {
    // releases before the PowerShell form wrote the paths JSON-quoted
    const legacy = [
      JSON.stringify("C:\\Tools\\bun.exe"),
      JSON.stringify(scriptPath),
    ].join(" ");
    const upgraded = mergeHookConfig(
      mergeHookConfig(undefined, legacy, scriptPath),
      command,
      scriptPath,
    );
    expect(JSON.stringify(upgraded)).toBe(
      JSON.stringify(mergeHookConfig(undefined, command, scriptPath)),
    );
  });

  test("PowerShell form: call operator, single-quoted spaced paths", () => {
    const spaced = slopwatchHookCommand({
      bunPath: "C:\\Program Files\\Bun\\bun.exe",
      hookScriptPath: "D:\\my tools\\hook.ts",
      serverUrl: "http://localhost:8787",
      token: "tok-1",
      shell: "powershell",
    });
    // PowerShell reads a leading quoted path as a string expression — only
    // `&` makes it a command — and takes backslashes bare, not JSON-escaped
    expect(spaced).toBe(
      "& 'C:\\Program Files\\Bun\\bun.exe' 'D:\\my tools\\hook.ts' --server-url 'http://localhost:8787' --token 'tok-1'",
    );
  });

  test("a single quote inside a path is doubled", () => {
    const quoted = slopwatchHookCommand({
      bunPath: "C:\\Tools\\bun.exe",
      hookScriptPath: "D:\\it's\\hook.ts",
      shell: "powershell",
    });
    expect(quoted).toContain("'D:\\it''s\\hook.ts'");
  });

  test("posix form is unchanged: JSON-quoted paths, no call operator", () => {
    const posix = slopwatchHookCommand({
      bunPath: "/usr/local/bin/bun",
      hookScriptPath: "/opt/my tools/hook.ts",
      shell: "posix",
    });
    expect(posix).toBe('"/usr/local/bin/bun" "/opt/my tools/hook.ts"');
  });
});

describe("codex install removeHookConfig", () => {
  test("removes ours, keeps unrelated entries in shared events", () => {
    const ours = mergeHookConfig(undefined, command, scriptPath);
    const withForeign = mergeHookConfig(
      ours,
      slopwatchHookCommand({
        bunPath: "C:\\Tools\\bun.exe",
        hookScriptPath: "C:\\foreign\\hook.ts",
      }),
      "C:\\foreign\\hook.ts",
    );
    const cleaned = removeHookConfig(withForeign, scriptPath);
    const hooks = cleaned.hooks as Record<string, unknown[]>;
    // every wired event keeps exactly the foreign entry it shared with ours
    for (const event of [
      "SessionStart",
      "UserPromptSubmit",
      "PostToolUse",
      "Stop",
      "SessionEnd",
    ]) {
      expect((hooks[event] as unknown[]).length).toBe(1);
    }
  });

  test("returns the input unchanged when nothing of ours exists", () => {
    const existing = {
      hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] },
    };
    const cleaned = removeHookConfig(existing, scriptPath);
    expect(JSON.stringify(cleaned)).toBe(JSON.stringify(existing));
  });
});

describe("codex install isOurEntry", () => {
  test("matches the plain and quoted script path", () => {
    const entry = {
      matcher: "",
      hooks: [
        { type: "command", command: `bun ${JSON.stringify(scriptPath)}` },
      ],
    };
    expect(isOurEntry(entry, scriptPath)).toBe(true);
    expect(isOurEntry(entry, "C:\\other\\hook.ts")).toBe(false);
    expect(isOurEntry(null, scriptPath)).toBe(false);
    expect(isOurEntry({ hooks: "nope" }, scriptPath)).toBe(false);
  });

  test("matches the PowerShell form", () => {
    const entry = {
      matcher: "",
      hooks: [{ type: "command", command }],
    };
    expect(isOurEntry(entry, scriptPath)).toBe(true);
  });
});
