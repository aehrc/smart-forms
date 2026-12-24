# Function: RepeatItem()

> **RepeatItem**(`props`): `Element`

Main component to render a repeating, non-group Questionnaire item.
Each row shows an answer from the QuestionnaireResponse, matched by answer id, so answers changed
outside the component (e.g. by a calculatedExpression) are shown and kept. Blank rows are not in the
QuestionnaireResponse, so local state keeps them as placeholders along with the row order.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `props` | `RepeatItemProps` |

## Returns

`Element`
