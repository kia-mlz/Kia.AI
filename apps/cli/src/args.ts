import { RESOURCE_PROFILES, type ResourceProfile } from "@kia/models";
import { PERMISSION_MODES, type PermissionMode } from "@kia/permissions";
import { MEMORY_CATEGORIES, type MemoryCategory } from "@kia/storage";

export const CLI_COMMANDS = [
  "chat",
  "ask",
  "models",
  "sessions",
  "memory",
  "skills",
  "plugins",
  "media",
  "engine",
  "learn",
  "train",
  "backup",
  "restore",
  "tests",
  "git",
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
  /** Confirm a model download or removal (the `--yes` flag). */
  yes?: boolean;
  /** Run detected tests now (`kia tests --run`). */
  run?: boolean;
  /** Search memories by meaning (`kia memory search --semantic`). */
  semantic?: boolean;
  /** Embedding model name for semantic memory search (`--embed-model`). */
  embedModel?: string;
  /** How long a loaded model stays in memory (`kia models load --keep-alive`). */
  keepAlive?: string;
  /** Commit message for `kia git commit`. */
  message?: string;
  /** Media backend name (`kia media --backend fake`). */
  backend?: string;
  /** Test timeout in milliseconds. */
  timeoutMs?: number;
  /** Learning daemon interval in seconds (`kia learn daemon --interval 300`). */
  interval?: number;
  /** MLX fine-tune base model (`kia train start --base`). */
  base?: string;
  /** MLX LoRA training iterations (`kia train start --iters`). */
  iters?: number;
  /** MLX LoRA batch size (`kia train start --batch-size`). */
  batchSize?: number;
  /** Number of layers to adapt (`kia train start --num-layers`). */
  numLayers?: number;
  /** Dataset format for MLX (`kia train prepare --format chat|text`). */
  datasetFormat?: "chat" | "text";
  /** GGUF precision after fusing (`kia train fuse --precision`). */
  precision?: "f16" | "q4_k_m" | "q8_0";
  /** Fine-tune run name (`kia train prepare --name`). */
  name?: string;
  /** Mask the prompt tokens during LoRA training. */
  maskPrompt?: boolean;
  /** Resume from an existing adapter file. */
  resume?: boolean;
  /** Copy the fine-tuned GGUF into the models folder. */
  install?: boolean;
  /** Skip GGUF conversion or GGUF tool setup. */
  noGguf?: boolean;
  profile?: ResourceProfile;
  /** Memory category for `kia memory add|list|search`. */
  category?: MemoryCategory;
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
    if (token === "-m") {
      const message = args.shift();
      if (!message) return { ...parsed, error: "-m needs a message." };
      parsed.message = message;
      continue;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const [flag, inline] = splitFlag(token);
    if (flag === "yes" || flag === "y") {
      parsed.yes = true;
      continue;
    }
    if (flag === "run") {
      parsed.run = true;
      continue;
    }
    if (flag === "semantic") {
      parsed.semantic = true;
      continue;
    }
    if (flag === "mask-prompt") {
      parsed.maskPrompt = true;
      continue;
    }
    if (flag === "resume") {
      parsed.resume = true;
      continue;
    }
    if (flag === "install") {
      parsed.install = true;
      continue;
    }
    if (flag === "no-gguf") {
      parsed.noGguf = true;
      continue;
    }
    const value = inline ?? args.shift();
    switch (flag) {
      case "message":
        if (!value) return { ...parsed, error: "--message needs a value." };
        parsed.message = value;
        break;
      case "timeout": {
        const number = Number(value);
        if (!value || !Number.isFinite(number) || number < 1000 || number > 600_000) {
          return { ...parsed, error: "--timeout must be milliseconds between 1000 and 600000." };
        }
        parsed.timeoutMs = Math.floor(number);
        break;
      }
      case "interval": {
        const number = Number(value);
        if (!value || !Number.isFinite(number) || number < 10 || number > 86_400) {
          return { ...parsed, error: "--interval must be seconds between 10 and 86400." };
        }
        parsed.interval = Math.floor(number);
        break;
      }
      case "base":
        if (!value || value.trim().length === 0) {
          return { ...parsed, error: "--base needs a model name." };
        }
        parsed.base = value.trim();
        break;
      case "iters": {
        const number = Number(value);
        if (!value || !Number.isInteger(number) || number < 1 || number > 100_000) {
          return { ...parsed, error: "--iters must be a whole number between 1 and 100000." };
        }
        parsed.iters = number;
        break;
      }
      case "batch-size": {
        const number = Number(value);
        if (!value || !Number.isInteger(number) || number < 1 || number > 64) {
          return { ...parsed, error: "--batch-size must be a whole number between 1 and 64." };
        }
        parsed.batchSize = number;
        break;
      }
      case "num-layers": {
        const number = Number(value);
        if (!value || !Number.isInteger(number) || number < 1 || number > 128) {
          return { ...parsed, error: "--num-layers must be a whole number between 1 and 128." };
        }
        parsed.numLayers = number;
        break;
      }
      case "format":
        if (value !== "chat" && value !== "text") {
          return { ...parsed, error: "--format must be chat or text." };
        }
        parsed.datasetFormat = value;
        break;
      case "precision":
        if (value !== "f16" && value !== "q4_k_m" && value !== "q8_0") {
          return { ...parsed, error: "--precision must be f16, q4_k_m, or q8_0." };
        }
        parsed.precision = value;
        break;
      case "name":
        if (!value || value.trim().length === 0) {
          return { ...parsed, error: "--name needs a value." };
        }
        parsed.name = value.trim();
        break;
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
      case "profile":
        if (!value || !RESOURCE_PROFILES.includes(value as ResourceProfile)) {
          return {
            ...parsed,
            error: `--profile must be one of: ${RESOURCE_PROFILES.join(", ")}.`,
          };
        }
        parsed.profile = value as ResourceProfile;
        break;
      case "category":
        if (!value || !MEMORY_CATEGORIES.includes(value as MemoryCategory)) {
          return {
            ...parsed,
            error: `--category must be one of: ${MEMORY_CATEGORIES.join(", ")}.`,
          };
        }
        parsed.category = value as MemoryCategory;
        break;
      case "embed-model":
        if (!value || value.trim().length === 0) {
          return { ...parsed, error: "--embed-model needs a value." };
        }
        parsed.embedModel = value.trim();
        break;
      case "keep-alive":
        if (!value || value.trim().length === 0) {
          return { ...parsed, error: "--keep-alive needs a value." };
        }
        parsed.keepAlive = value.trim();
        break;
      case "backend":
        if (!value || value.trim().length === 0) {
          return { ...parsed, error: "--backend needs a value." };
        }
        parsed.backend = value.trim();
        break;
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
  kia models [list] [options]   List installed models with a fit report
  kia models pull <name>        Download a model (asks first, or use --yes)
  kia models remove <name>      Remove a local model (asks first, or use --yes)
  kia models loaded            Show models in memory with actual memory use
  kia models load <name>        Load an installed model into memory (--keep-alive 5m)
  kia models unload <name>      Remove a model from memory (files stay on disk)
  kia sessions                  List saved conversations
  kia memory [list]             List saved memories
  kia memory search <text>      Search memories by keyword (add --semantic for meaning)
  kia memory index              Build local embeddings for saved memories (optional)
  kia memory add <text>         Add a memory you write yourself
  kia memory delete <id>        Delete one memory
  kia memory mode [off|ask|auto]
                                Show or set automatic memory extraction
  kia memory extract [options]  Find memories in a saved session and save them
  kia skills [list|show <name>] List available skills or show one
  kia plugins [list]            List discovered plugins and their state
  kia plugins enable <name>     Enable a plugin's skills, MCP servers, and hooks
  kia plugins disable <name>    Disable a plugin
  kia media [list]              List media jobs
  kia media image <prompt>      Queue an image generation job (add --run to run now)
  kia media edit <file> <text>  Queue an image edit job (add --run to run now)
  kia media understand <file> [question]
                                Queue an image understanding job (add --run)
  kia media audio <file>        Queue an audio transcription job (add --run)
  kia media video <prompt>      Queue a video generation job (add --run)
  kia media run                 Process queued media jobs (--backend fake|none)
  kia media cancel <id>         Cancel a queued media job
  kia engine [status|list]      Show the built-in model engine and models
  kia engine install [--yes]    Download the bundled llama.cpp runtime (macOS arm64)
  kia engine pull <model> [--yes]
                                Download a GGUF model from the catalog
  kia engine remove <model> [--yes]
                                Delete an installed model file
  kia learn add <kind> <target> Add a learning source: project <path> | github <owner/repo> |
                                web <url> | note <text>
  kia learn [list]              List learning sources and their state
  kia learn remove <id>         Remove a learning source and its chunks
  kia learn sync [id] [--yes]   Ingest sources into the local knowledge base (and embed them)
  kia learn search <text> [--semantic]
                                Search the local knowledge base
  kia learn index               Build embeddings for saved knowledge chunks
  kia learn export <file>       Write knowledge and chats as JSONL for optional fine-tuning
  kia learn auto [on|off|status] Turn the automatic learning loop on or off
  kia learn daemon [--interval s]
                                Run the learning loop on a timer until stopped
  kia learn status              Show knowledge counts and recent learning runs
  kia train status              Show whether the optional MLX fine-tune tools are ready
  kia train setup [--yes] [--no-gguf]
                                Install MLX + mlx-lm in a private env (and GGUF tools)
  kia train prepare <file.jsonl> [--format chat|text] [--name <name>]
                                Turn kia learn export output into MLX dataset files
  kia train start <file.jsonl|run-id> [--yes] [--base <hf-repo>] [--iters <n>]
       [--batch-size <n>] [--num-layers <n>] [--mask-prompt] [--resume]
                                Train a LoRA adapter with MLX (downloads the base model)
  kia train list                List fine-tune runs
  kia train fuse <run-id> [--no-gguf] [--precision f16|q4_k_m|q8_0] [--install]
                                Merge the adapter into the base model and export GGUF
  kia backup                    Write a backup of the database
  kia restore <file>            Restore the database from a backup
  kia tests [name] [options]    List project test commands; --run executes one
  kia git [status|branch|switch|commit|suggest]
                                Git status, branch, and commit help
  kia doctor [options]          Check database, workspace, and model server
  kia help                      Show this text
  kia version                   Show the version

Options:
  --model <name>       Model to use (default: setting "model", else qwen2.5-3b-instruct
                       for the built-in engine, kia-chat for the cloud API)
  --mode <mode>        suggest | ask | auto-edit | full-auto (default: ask)
  --workspace <path>   Workspace folder (default: current folder)
  --session <id>       Continue an existing session
  --profile <profile>  low | balanced | high memory budget (default: balanced)
  --yes                Confirm a download, removal, or test run without a prompt
  --run                Run the detected test command (kia tests)
  --timeout <ms>       Test timeout in milliseconds (default 120000)
  -m, --message <text> Commit message (kia git commit)
  --category <name>    Memory category: working | conversation | user | project |
                       knowledge | execution | skill (default: user)
  --semantic           Search memories by meaning with a local embedding model
  --embed-model <name> Embedding model for semantic memory search
                       (default: setting "memory.embeddingModel", else nomic-embed-text)
  --keep-alive <value> How long a model stays loaded in the local dev engine (default 5m)
  --interval <seconds> Learning daemon cycle in seconds (default: setting, else 3600)
  --base <model>       Base model for MLX fine-tuning (HF repo, local path, or qwen2.5-3b-instruct)
  --iters <n>          LoRA training iterations (default 200)
  --batch-size <n>     LoRA batch size (default 1)
  --num-layers <n>     Layers to adapt (default 8)
  --format <name>      Dataset format for MLX: chat | text (default chat)
  --precision <name>   GGUF precision for fused weights: f16 | q4_k_m | q8_0 (default q4_k_m)
  --name <name>        Name for a fine-tune run
  --mask-prompt        Train only on the assistant answer tokens
  --resume             Resume LoRA training from the saved adapter
  --install            Copy the fine-tuned GGUF into Kia's models folder
  --no-gguf            Skip GGUF tools or GGUF output
  --backend <name>     Media backend: none | fake (default: setting "media.backend", else none)

Chat commands:
  /exit                Leave the chat
  /mode <mode>         Change the permission mode
  /model <name>        Change the model
  /new                 Start a new session
  /help                Show chat commands

Environment:
  KIA_HOME      Override the Kia data folder (default ~/.kia)
  KIA_CLOUD_API_URL  Kia.AI cloud API base URL. When set, the cloud backend is used.
  KIA_CLOUD_API_KEY  Kia.AI account API key for the cloud backend
  KIA_PROVIDER       Model backend: cloud | native (local dev engine) | fake
  KIA_MODEL          Default model name
  GITHUB_TOKEN       Optional GitHub token for higher rate limits when learning repos
`;
