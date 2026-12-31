import { PERMISSION_MODES, type PermissionMode } from "@kia/permissions";

export const CLI_COMMANDS = [
  "chat",
  "ask",
  "models",
  "sessions",
  "backup",
  "restore",
  "doctor",
  "help",
  "version",
] as const;

export type CliCommandName = (typeof CLI_COMMANDS)[number];

export interface ParsedArgs {
  command: CliCommandName;
  positionals: string[];
  model?: string;
  mode?: PermissionMode;
  workspace?: string;
  session?: string;
  error?: string;
}

/**
 * Parse command line arguments without any dependency.
 * Unknown flags and bad values become `error`, never a silent default.
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const args = [...argv];
  const first = args.shift() ?? "help";
  if (first === "--help" || first === "-h") return { command: "help", positionals: [] };
  if (first === "--version" || first === "-v") return { command: "version", positionals: [] };
  if (!CLI_COMMANDS.includes(first as CliCommandName)) {
    return {
      command: "help",
      positionals: [],
      error: `Unknown command: ${first}`,
    };
  }
  const command = first as CliCommandName;
  const positionals: string[] = [];
  const parsed: ParsedArgs = { command, positionals };

  while (args.length > 0) {
    const token = args.shift();
    if (token === undefined) break;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const [flag, inline] = splitFlag(token);
    const value = inline ?? args.shift();
    switch (flag) {
      case "model":
        if (!value) return { ...parsed, error: "--model needs a value." };
        parsed.model = value;
        break;
      case "workspace":
        if (!value) return { ...parsed, error: "--workspace needs a value." };
        parsed.workspace = value;
        break;
      case "session":
        if (!value) return { ...parsed, error: "--session needs a value." };
        parsed.session = value;
        break;
      case "mode": {
        if (!value || !PERMISSION_MODES.includes(value as PermissionMode)) {
          return {
            ...parsed,
            error: `--mode must be one of: ${PERMISSION_MODES.join(", ")}.`,
          };
        }
        parsed.mode = value as PermissionMode;
        break;
      }
      case "help":
        parsed.command = "help";
        break;
      case "version":
        parsed.command = "version";
        break;
      default:
        return { ...parsed, error: `Unknown option: --${flag}` };
    }
  }
  return parsed;
}

function splitFlag(token: string): [string, string | undefined] {
  const eq = token.indexOf("=");
  if (eq < 0) return [token.slice(2), undefined];
  return [token.slice(2, eq), token.slice(eq + 1)];
}

export const HELP_TEXT = `Kia.AI command line

Usage:
  kia chat [options]            Start an interactive chat
  kia ask <text...> [options]   Send one task and print the answer
  kia models [options]          List models on the local Ollama server
  kia sessions                  List saved conversations
  kia backup                    Write a backup of the database
  kia restore <file>            Restore the database from a backup
  kia doctor [options]          Check database, workspace, and model server
  kia help                      Show this text
  kia version                   Show the version

Options:
  --model <name>       Model to use (default: setting "model", else llama3.2:3b)
  --mode <mode>        suggest | ask | auto-edit | full-auto (default: ask)
  --workspace <path>   Workspace folder (default: current folder)
  --session <id>       Continue an existing session

Chat commands:
  /exit                Leave the chat
  /mode <mode>         Change the permission mode
  /model <name>        Change the model
  /new                 Start a new session
  /help                Show chat commands

Environment:
  KIA_HOME     Override the Kia data folder (default ~/.kia)
  OLLAMA_HOST  Ollama server URL (default http://127.0.0.1:11434)
  KIA_MODEL    Default model name
`;
