# Provider error log line

When an agent run fails on the model provider — after the SDK's own retries and the fallback
chain gave up — the server writes one `warn` line next to the existing `Upstream model error`
line. It is written by `createTerminalRunErrorObserver`
(`packages/api/src/agents/failures/terminal.ts`) for the chat, resume, OpenAI-compatible and
Responses ingresses. Non-agent chats run as ephemeral agents, so they take the same path.

```
<time> warn: [provider-error] [<source>] provider=openrouter endpoint=OpenRouter model=anthropic/claude-sonnet status=402 errcode=insufficient_credits
```

| Field | Source | Notes |
|-------|--------|-------|
| `provider` | LangChain `ls_provider` of the failed call | e.g. `openai`, `anthropic`, `openrouter` |
| `endpoint` | the agent's endpoint | a custom endpoint shows its configured name |
| `model` | LangChain `ls_model_name` of the failed call | the model that failed, not the agent's primary one |
| `status` | HTTP status of the provider response | |
| `errcode`, `errtype` | the provider's error code and type, else the first valid one on its `error` body or `cause` chain | multi-word snake_case (`insufficient_credits`), a Node system code (`ECONNRESET`), an undici code (`UND_ERR_SOCKET`) or a short number; anything else (a single word, mixed case, a secret-shaped token) is logged as `other` |

`provider`, `endpoint` and `model` are logged only when made of `[A-Za-z0-9._:/@-]` (at most 128
characters) and not shaped like an e-mail or a credential (`sk-…`, `AKIA…`, `AIza…`, a long unbroken
token); anything else is logged as `other`. Model names are validated against the endpoint's model
list before a run (`validateAgentModel`), and endpoint names come from `librechat.yaml`. Values with
quotes would be written quoted (`"..."`).

Never logged: the provider's message, the prompt, the model's answer, request bodies or headers.
An OpenAI-compatible gateway may echo the prompt in its error message, and the log store is
shared across tenants, so the message stays out whatever the tenant's content protection.

The code field is `errcode`, not `code`: the deployed log redaction masks any `code=` value as
an OAuth authorization code.

The fields live in the message text because the deployed console format (`CONSOLE_JSON=false`)
prints only the message; with `CONSOLE_JSON=true` the same fields are also JSON metadata.
`terminal.logging.spec.ts` checks both through the real logger.

## LogQL

Count by provider, model and status over the last day, per tenant. Each value runs up to the next
space or escape sequence (the console format colorizes the line):

```logql
sum by (tenant, provider, model, status, errcode) (
  count_over_time(
    {tenant=~".+"} |= "[provider-error]"
      | regexp `provider=(?P<provider>[^\s"\x1b]+)`
      | regexp `model=(?P<model>[^\s"\x1b]+)`
      | regexp `status=(?P<status>\d+)`
      | regexp `errcode=(?P<errcode>[^\s"\x1b]+)`
    [24h]
  )
)
```

Narrow `{tenant=~".+"}` to one tenant with `{tenant="<slug>"}`; the `container` label is the
app's compose service name, which differs per tenant.
