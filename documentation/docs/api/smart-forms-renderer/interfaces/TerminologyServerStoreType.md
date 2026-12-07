# Interface: TerminologyServerStoreType

TerminologyServerStore properties and methods
Properties can be accessed for fine-grain details.
Methods are usually used internally. The exceptions are `setUrl` and `setRequestOptions`
(with their reset counterparts), which are the supported public entry points for configuring
the terminology server URL and the terminology transport.

## Properties

### fetchTerminologyCallback

> **fetchTerminologyCallback**: [`FetchTerminologyCallback`](FetchTerminologyCallback.md) \| `null`

The injected terminology transport, or `null` to use the built-in `fhirclient` one

***

### requestTimeoutMs

> **requestTimeoutMs**: `number`

The timeout applied to build-time batch value set expansion, in milliseconds

***

### resetRequestOptions()

> **resetRequestOptions**: () => `void`

Reset every terminology request option to its default

#### Returns

`void`

***

### resetUrl()

> **resetUrl**: () => `void`

Reset the terminology server URL to the default

#### Returns

`void`

***

### setRequestOptions()

> **setRequestOptions**: (`options`) => `void`

Set one or more terminology request options, leaving the rest untouched

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `options` | [`TerminologyRequestOptions`](TerminologyRequestOptions.md) |

#### Returns

`void`

***

### setUrl()

> **setUrl**: (`newUrl`) => `void`

Set the terminology server URL

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `newUrl` | `string` |

#### Returns

`void`

***

### url

> **url**: `string`

The current terminology server URL
