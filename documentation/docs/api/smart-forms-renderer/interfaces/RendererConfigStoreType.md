# Interface: RendererConfigStoreType

RendererConfigStore properties and methods

## Properties

### disableHeadingFocusOnTabSwitch

> **disableHeadingFocusOnTabSwitch**: `boolean`

***

### disablePageButtons

> **disablePageButtons**: `boolean`

***

### disablePageCardView

> **disablePageCardView**: `boolean`

***

### disableTabButtons

> **disableTabButtons**: `boolean`

***

### enableWhenAsReadOnly

> **enableWhenAsReadOnly**: `boolean` \| `Set`\<`"string"` \| `"boolean"` \| `"display"` \| `"group"` \| `"question"` \| `"decimal"` \| `"integer"` \| `"date"` \| `"dateTime"` \| `"time"` \| `"text"` \| `"url"` \| `"choice"` \| `"open-choice"` \| `"attachment"` \| `"reference"` \| `"quantity"`\>

***

### hideClearButton

> **hideClearButton**: `boolean`

***

### hideQuantityComparatorField

> **hideQuantityComparatorField**: `boolean`

***

### hideQuestionnaireTitle

> **hideQuestionnaireTitle**: `boolean`

***

### inputsFlexGrow

> **inputsFlexGrow**: `boolean`

***

### itemResponsive

> **itemResponsive**: `object`

#### columnGapPixels

> **columnGapPixels**: `number`

#### fieldBreakpoints

> **fieldBreakpoints**: `Partial`\<`Breakpoints`\[`"values"`\]\>

#### labelBreakpoints

> **labelBreakpoints**: `Partial`\<`Breakpoints`\[`"values"`\]\>

#### rowGapPixels

> **rowGapPixels**: `number`

***

### locale

> **locale**: `string` \| `undefined`

***

### readOnlyVisualStyle

> **readOnlyVisualStyle**: `"disabled"` \| `"readonly"`

***

### rendererStrings

> **rendererStrings**: [`RendererStrings`](RendererStrings.md)

***

### requiredIndicatorPosition

> **requiredIndicatorPosition**: `"start"` \| `"end"`

***

### reverseBooleanYesNo

> **reverseBooleanYesNo**: `boolean`

***

### setRendererConfig()

> **setRendererConfig**: (`params`) => `void`

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `params` | [`RendererConfig`](RendererConfig.md) |

#### Returns

`void`

***

### showTabbedFormAt

> **showTabbedFormAt**: [`UseResponsiveProps`](UseResponsiveProps.md)

***

### tabListStickyTop

> **tabListStickyTop**: `number`

***

### tabListWidthOrResponsive

> **tabListWidthOrResponsive**: `number` \| \{ `tabContentBreakpoints`: `Partial`\<`Breakpoints`\[`"values"`\]\>; `tabListBreakpoints`: `Partial`\<`Breakpoints`\[`"values"`\]\>; \}

***

### textFieldWidth

> **textFieldWidth**: `number`
