# Function: buildForm()

> **buildForm**(`params`): `Promise`\<`boolean`\>

Build the form with an initial Questionnaire and an optional filled QuestionnaireResponse.
If a QuestionnaireResponse is not provided, an empty QuestionnaireResponse is set as the initial QuestionnaireResponse.

The build process also supports:
- Applying readOnly mode to all items in the form view
- Providing a default terminology server URL (fallbacks to a public Ontoserver instance if not provided)
- Passing additional SDC variables into the FhirPathContext (e.g. for pre-population purposes)
- Adjusting renderer styling and behaviour via `rendererConfigStore`
- Overriding QuestionnaireItem rendering via `qItemOverrideComponents`
- Overriding SDC UI controls via `sdcUiOverrideComponents`

The most recent call wins. If `buildForm()` is called again before an earlier call finishes,
the earlier call stops writing to the stores and resolves to `false` without building its form.
Form updates queued or in progress when `buildForm()` is called, or made on the previous form while it builds, are discarded.
The new form starts with an empty change history.
If this call fails after it published its questionnaire but before its response, or while an earlier call
it replaced was unfinished and any of the overlapping calls had published its questionnaire,
the form is destroyed rather than left half-built.
Otherwise, the form in the stores is kept: the last built form with its unsaved answers,
or this call's form if only its first expression run failed.
Keeping the form does not roll back the renderer config or the terminology server URL that the failed call already set.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `params` | [`BuildFormParams`](../interfaces/BuildFormParams.md) | [BuildFormParams](../interfaces/BuildFormParams.md) containing the configuration for building the form |

## Returns

`Promise`\<`boolean`\>

`true` if the form was built, `false` if a newer `buildForm()` call replaced this one
