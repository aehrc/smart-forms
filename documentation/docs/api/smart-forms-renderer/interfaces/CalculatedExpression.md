# Interface: CalculatedExpression

CalculatedExpression interface

## Properties

### appliedInstanceIds?

> `optional` **appliedInstanceIds**: `string`[]

For an item in a repeating group, the ids of the group instances the value has been applied to - written into, or left alone because the instance already had an answer or the value was empty. Instances not listed get the current value written into them

***

### expression

> **expression**: `string`

CalculatedExpression FHIRPath expression

***

### from

> **from**: `"item"` \| `"item._text"` \| `"item._text.aria-label"` \| `"item._prefix"` \| `"item._answerValueSet"`

Whether the expressions is for the item itself, for item._text, item._prefix or item._answerValueSet

***

### value?

> `optional` **value**: `string` \| `number` \| `boolean` \| `object` \| `null`

Evaluated value of the expression via FHIRPath
