/**
 * The model a side call (title, activity label) is billed on, read from what it sends.
 *
 * `billingModel` wins when the provider reports one: the wire model is then a deployment
 * alias, mapped in config or fixed by the URL, and the requested model is what it serves.
 * Otherwise the LangChain OpenAI client runs `model ?? modelName`, both final (after
 * `addParams`/`dropParams`), so the bill follows the same precedence. `fallback`, the
 * requested model, covers options carrying neither: the client would then send its own
 * default model, which nobody configured or priced.
 */
export function getBilledModel(
  clientOptions: { model?: string | null; modelName?: string | null },
  billingModel?: string,
  fallback?: string | null,
): string | undefined {
  return billingModel || (clientOptions.model ?? clientOptions.modelName) || fallback || undefined;
}
