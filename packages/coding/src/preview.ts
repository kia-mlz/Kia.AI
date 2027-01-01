import type { ToolCall } from "@kia/providers";
import type { Result } from "@kia/shared";
import {
  type ChangeError,
  type ChangeRequest,
  type ProposedChange,
  proposeChanges,
} from "./changes.ts";

/**
 * Build a preview for a model tool call that changes a file (`write_file` or
 * `edit_file`). Returns undefined for other tools and null when the arguments
 * do not fit the expected shape.
 */
export async function previewFromToolCall(
  workspace: string,
  call: ToolCall,
): Promise<Result<ProposedChange, ChangeError> | undefined> {
  const args = call.arguments ?? {};
  if (call.name === "write_file") {
    if (typeof args.path !== "string" || typeof args.content !== "string") return undefined;
    const request: ChangeRequest = { kind: "write", path: args.path, content: args.content };
    const result = await proposeChanges(workspace, [request]);
    return result.ok ? { ok: true, value: first(result.value) } : result;
  }
  if (call.name === "edit_file") {
    if (
      typeof args.path !== "string" ||
      typeof args.old_string !== "string" ||
      typeof args.new_string !== "string"
    ) {
      return undefined;
    }
    const request: ChangeRequest = {
      kind: "edit",
      path: args.path,
      oldString: args.old_string,
      newString: args.new_string,
      ...(typeof args.replace_all === "boolean" ? { replaceAll: args.replace_all } : {}),
    };
    const result = await proposeChanges(workspace, [request]);
    return result.ok ? { ok: true, value: first(result.value) } : result;
  }
  return undefined;
}

function first(changes: readonly ProposedChange[]): ProposedChange {
  const change = changes[0];
  if (!change) throw new Error("No change was proposed.");
  return change;
}
