export type TrainerErrorCode =
  | "consent_required"
  | "unsupported_platform"
  | "not_installed"
  | "missing_dataset"
  | "invalid_dataset"
  | "invalid_run"
  | "missing_converter"
  | "process_failed"
  | "cancelled";

const RECOVERY: Record<TrainerErrorCode, string> = {
  consent_required: "Run the command again with --yes to confirm.",
  unsupported_platform: "The MLX fine-tune path supports macOS on Apple Silicon for now.",
  not_installed: "Install the optional trainer with: kia train setup --yes",
  missing_dataset: "Create a dataset first with: kia learn export data.jsonl",
  invalid_dataset: "Fix the JSONL file or export it again with: kia learn export data.jsonl",
  invalid_run: "Run `kia train list` to see fine-tune runs.",
  missing_converter: "Install the GGUF tools with: kia train setup --yes (or fuse with --no-gguf).",
  process_failed: "Read the output above, fix the problem, and run the command again.",
  cancelled: "Run the command again when ready.",
};

export class TrainerError extends Error {
  readonly code: TrainerErrorCode;
  readonly recovery: string;

  constructor(code: TrainerErrorCode, message: string, recovery?: string) {
    super(message);
    this.name = "TrainerError";
    this.code = code;
    this.recovery = recovery ?? RECOVERY[code];
  }
}
