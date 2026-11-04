# Cache flush scope

The Redis flush requires a non-empty `REDIS_KEY_PREFIX` or the environment variable named by `REDIS_KEY_PREFIX_VAR`. It scans and deletes only keys under that deployment prefix, including on cluster masters, and fails before connecting when no unambiguous prefix is configured. It no longer uses `FLUSHDB`.

This is a deployment-wide operation: it still affects every tenant sharing that prefix, and the file cache is shared as well. Run it only for intentional whole-deployment maintenance; it is not a per-tenant invalidation tool. Existing automation without a Redis prefix must be updated.
