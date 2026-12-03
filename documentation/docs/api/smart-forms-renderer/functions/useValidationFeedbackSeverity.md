# Function: useValidationFeedbackSeverity()

> **useValidationFeedbackSeverity**(`qItem`, `feedbackFromParent`): [`ValidationFeedbackWithSeverity`](../interfaces/ValidationFeedbackWithSeverity.md)

Returns both the human-readable validation feedback message and its severity
(`'error'` or `'warning'`), allowing field components to style advisory warnings
differently from blocking errors.

Use this hook in place of the deprecated [useValidationFeedback](useValidationFeedback.md).

## Parameters

| Parameter | Type |
| ------ | ------ |
| `qItem` | `QuestionnaireItem` |
| `feedbackFromParent` | `string` \| `undefined` |

## Returns

[`ValidationFeedbackWithSeverity`](../interfaces/ValidationFeedbackWithSeverity.md)
