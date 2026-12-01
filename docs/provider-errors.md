# Provider error log line

When an agent run fails on the model provider — after the SDK's own retries and the fallback
chain gave up — the server writes one `warn` line next to the existing `Upstream model error`
line. It is written by `createTerminalRunErrorObserver`
(`packages/api/src/agents/failures/terminal.ts`) for the chat, resume, OpenAI-compatible and
Responses ingresses. Non-agent chats run as ephemeral agents, so they take the same path.

```
<time> warn: [provider-error] [<source>] provider=openrouter endpoint=OpenRouter model=anthropic/claude-sonnet status=402 code=insufficient_credits
```

| Field | Source | Notes |
|-------|--------|-------|
| `provider` | LangChain `ls_provider` of the failed call | e.g. `openai`, `anthropic`, `openrouter` |
| `endpoint` | the agent's endpoint | a custom endpoint shows its configured name |
| `model` | LangChain `ls_model_name` of the failed call | the model that failed, not the agent's primary one |
| `status` | HTTP status of the provider response | |
| `code`, `type` | the provider's error code and type | kept only when they are a machine identifier (`[A-Za-z0-9_.:-]{1,64}`) |
| `message` | first line of the provider's message, at most 200 characters | only when no content protection (`filters`, `messageFilter.pii`) applies — the same rule that decides whether the user sees it. Keys (`sk-…`), organization ids (`org-…`), bearer tokens and URL paths are masked |

Never logged: the prompt, the model's answer, request bodies, headers, or any line after the
first of the provider's message. Values with spaces or quotes are written quoted (`"..."`).

The fields live in the message text because the deployed console format (`CONSOLE_JSON=false`)
prints only the message; with `CONSOLE_JSON=true` the same fields are also JSON metadata.

## LogQL

Count by provider, model and status over the last day, per tenant:

```logql
sum by (tenant, provider, model, status) (
  count_over_time(
    {tenant=~".+"} |= "[provider-error]"
      | regexp `provider=(?P<provider>\S+)`
      | regexp `model=(?P<model>\S+)`
      | regexp `status=(?P<status>\d+)`
    [24h]
  )
)
```

A specific provider sentence, such as OpenRouter's credit check timeout:

```logql
sum by (tenant) (count_over_time({tenant=~".+"} |= "[provider-error]" |= "could not verify available credits" [24h]))
```

That one is visible only on tenants without content protection, since the message is omitted
otherwise; `status` and `code` are always present.

Narrow `{tenant=~".+"}` to one tenant with `{tenant="<slug>"}`; the `container` label is the
app's compose service name, which differs per tenant.
