# Function: RepeatGroup()

> **RepeatGroup**(`props`): `Element`

Main component to render a repeating, group Questionnaire item.
Each instance shows an instance from the QuestionnaireResponse, matched by instance id, so answers
changed outside the component (e.g. by a calculatedExpression) show up. Local state only keeps the
order of the instances and the blank instances added with "Add Item", which are not in the
QuestionnaireResponse until they are filled in.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `props` | `RepeatGroupProps` |

## Returns

`Element`
