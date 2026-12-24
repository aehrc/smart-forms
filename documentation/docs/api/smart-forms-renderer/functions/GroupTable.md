# Function: GroupTable()

> **GroupTable**(`props`): `Element` \| `null`

Main component to render a Group Table (gtable) Questionnaire item.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `props` | `GroupTableProps` |

## Returns

`Element` \| `null`

## See

[https://hl7.org/fhir/extensions/CodeSystem-questionnaire-item-control.html](https://hl7.org/fhir/extensions/CodeSystem-questionnaire-item-control.html)

Selected rows show their instance from the QuestionnaireResponse, matched by id, so answers
changed outside the component (e.g. by a calculatedExpression) show up. Local state keeps the order
of the rows, the blank rows added with "Add Row" and the unselected rows, which are not in the
QuestionnaireResponse. Calculated values are written into unselected rows here when they change,
as the calculation engine only writes into the QuestionnaireResponse.

A non-repeating gtable has a single row, its group item, which has no id.
