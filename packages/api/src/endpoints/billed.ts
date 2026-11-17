/**
 * The model a side call (title, activity label) is billed on, read from what it sends.
 *
 * `billingModel` wins when the provider reports one: the wire model is then a deployment
 * alias or the deployment is fixed by the URL. Otherwise the LangChain OpenAI client runs
 * `model ?? modelName`, both final (after `addParams`/`dropParams`), so the bill follows
 * the same precedence; `fallback` covers a config that sends neither.
 */
export function getBilledModel(
  clientOptions: { model?: string | null; modelName?: string | null },
  billingModel?: string,
  fallback?: string | null,
): string | undefined {
  return billingModel || (clientOptions.model ?? clientOptions.modelName) || fallback || undefined;
}
