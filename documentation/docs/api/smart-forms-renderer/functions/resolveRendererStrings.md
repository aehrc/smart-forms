# Function: resolveRendererStrings()

> **resolveRendererStrings**(`overrides?`): [`RendererStrings`](../interfaces/RendererStrings.md)

Resolve the effective renderer strings for the given consumer-supplied
partial catalog.

Missing keys fall back to the English defaults ([defaultRendererStrings](../variables/defaultRendererStrings.md)),
so this never throws. The renderer bundles no translations — consuming apps own
their translation files and pass them in via the renderer config `rendererStrings`
option (see `buildForm({ rendererConfigOptions: { rendererStrings } })`).

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `overrides?` | `Partial`\<[`RendererStrings`](../interfaces/RendererStrings.md)\> | Consumer-supplied strings that take precedence over the English defaults. |

## Returns

[`RendererStrings`](../interfaces/RendererStrings.md)
