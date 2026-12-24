# Change log

This log documents changes for [@aehrc/sdc-populate](https://www.npmjs.com/package/@aehrc/sdc-populate). This project follows
[Semantic Versioning](http://semver.org/).

Changelog only includes changes from version 4.0.0 onwards.

## [4.7.4] - 2026-12-24
### Fixed
- Fixed a question's populated child items being placed in `item.item` next to `answer`. As FHIR R4 requires, they are now nested within each of the question's answers (`answer[].item`). If the question gets no answer, its populated child items are kept in an answer without a value. See issue [#2229](https://github.com/aehrc/smart-forms/issues/2229)
- Fixed `initialExpression` and `itemPopulationContext` expressions in other languages (e.g. CQL, `application/x-fhir-query`) being evaluated as FHIRPath. Only `text/fhirpath` expressions are evaluated now, and each skipped expression gives a not-supported warning. `initialExpression`s that use the variable of a skipped `itemPopulationContext` are not evaluated. See issue [#2164](https://github.com/aehrc/smart-forms/issues/2164)
- Fixed FHIRPath embeddings in `x-fhir-query` expressions being replaced through an unescaped regular expression. Embeddings containing characters such as `(`, `)`, `|` or `+` could fail population or rewrite other queries. Embeddings are now replaced as literal text, and their values are percent-encoded in the query string. See issue [#2163](https://github.com/aehrc/smart-forms/issues/2163)
- Fixed item-level FHIRPath variables never being evaluated when the Questionnaire has no root extensions. See issue [#2162](https://github.com/aehrc/smart-forms/issues/2162)

## [4.7.3] - 2026-12-03
### Fixed
- Fixed `$populate` ignoring `answerOption.initialSelected`, so defaults were lost whenever a form was pre-populated. An `initialExpression` that yields a value still takes precedence. See issue [#2195](https://github.com/aehrc/smart-forms/issues/2195)
- Fixed number-typed values not matching `valueInteger` answerOptions. See PR [#2139](https://github.com/aehrc/smart-forms/pull/2139)
- Fixed populated answers carrying extensions from the source resource (e.g. the AU-base medication-type extension on a `MedicationStatement` coding), which are not conformant on a `QuestionnaireResponse` answer. Extensions are now stripped from source-derived `Coding` and `Quantity` values, while Questionnaire-authored codings keep theirs. See issue [#2087](https://github.com/aehrc/smart-forms/issues/2087)
- Fixed answers on items that also have child items not being filtered against their value set or answer options. See issue [#2121](https://github.com/aehrc/smart-forms/issues/2121)
### Changed
- Upgraded `fhirpath` from 4.x to 5.x.

## [4.7.2] - 2026-09-10
### Fixed
- Fixed `$populate` silently dropping `open-choice` answers whose value is not present in `answerOption` - the FHIR spec allows open-choice items to hold answers outside the listed options. Also fixed several related answer-matching bugs: `Coding` values from FHIRPath expressions (e.g. `%condition.code.coding.first()`) are now matched against `answerOption`s by code/display instead of failing to match at all, `answerOption`s with a zero-valued `valueInteger` are matched correctly, and `Coding`s that legally omit `system` or `code` no longer fall back to an invalid `valueString`. See issue [#2096](https://github.com/aehrc/smart-forms/issues/2096)
### Changed
- Replaced the `moment` dependency with `dayjs` for date/time parsing in `constructResponse`, removing a redundant second date library.

## [4.7.1] - 2026-07-03
### Fixed
- Fixed false-positive `OperationOutcomeIssue` errors for `toString()` and similar single-item FHIRPath functions in repeat group `initialExpression`s. Children of repeating `itemPopulationContext` groups are now excluded from global pre-evaluation and are always evaluated against the correctly scoped per-item context; children of non-repeating `itemPopulationContext` groups continue to be evaluated globally.
- Increased populate operation timeout to 30 seconds, reducing false "Form not populated" errors caused by transient server slowness (e.g. cold caches on first use).

## [4.7.0] - 2026-03-25
### Added
- Enable the FHIRPath `resolve()` function. The `fhirServerUrl` is now threaded through FHIRPath evaluations, allowing expressions that use `resolve()` to fetch referenced resources from the FHIR server. This also includes an upgrade of the `fhirpath` dependency from v3 to v4. See issue [#1806](https://github.com/aehrc/smart-forms/issues/1806)
### Fixed
- Fixed `$lookup` not being performed for all codings in repeat group instances by moving display value lookup to operate on the final QuestionnaireResponse items rather than on initial expressions. See issue [#1833](https://github.com/aehrc/smart-forms/issues/1833)

## [4.6.3] - 2026-03-11
### Fixed
- Relaxed restriction on `fhirContext` launch context entries - `type` is no longer required. Resource type is now inferred from the `reference` if `type` is not provided.
- Resolved `fhirContext` references are now used to prepopulate questionnaire items.

## [4.6.2] - 2025-08-07
#### Fixed
- Make error handling in fhirpath evaluations more lenient (remove e instanceof Error check), due to fhirpath.js async evaluation returning a string error message instead of an Error object which results in the error being muted on development builds (surprising it works on production).
- Remove unnecessary (or even wrong) client-side sorting based on effectiveDates and recordedDate in Observation and Conditions respectively.
- Reduce bundle size by removing tests and tets data from published package.

## [4.6.0] - 2025-07-24
#### Fixed
- Add fhirContext handling when creating $populate input parameters.
- Increase tolerance of isLaunchContext() so that it can handle more launch contexts beyond the ones defined in https://hl7.org/fhir/uv/sdc/ValueSet-launchContext.html.
- Add timeoutMs parameter to populateQuestionnaire() input parameters.

## [4.5.0] - 2025-07-14
#### Added
- Add display element to `QR.subject` and `QR.author`.

## [4.4.0] - 2025-07-10
#### Fixed
- Add support for child items consuming itemPopulationContext to access fhirPathContext.

## [4.3.1] - 2025-06-18
#### Fixed
- In non-repeating QuestionnaireItems, strictly only populate one answer (the first answer), even if initialExpression evaluates to multiple answers.

## [4.3.0] - 2025-06-03
#### Fixed
- Fixed an [issue](https://github.com/aehrc/smart-forms/issues/1258) where a repeating group using ItemPopulationContext only looks at the first item in the group to determine the itemPopulationContext used.
- Included author and authored property when creating a QuestionnaireResponse.

## [4.1.0] - 2025-05-07
#### Fixed
- Use the same removeEmptyAnswers() implementation as the renderer, which is more battle tested.

## [4.0.0] - 2025-05-07
#### Fixed
- Interface changes: `FetchResourceCallback`, `FetchTerminologyCallback`, `FetchResourceRequestConfig`, `FetchTerminologyRequestConfig`.
- It is now a requirement for `FetchResourceRequestConfig` to have a sourceServerUrl as the FHIR server URL to fetch resources from.
- It is now a requirement for `FetchTerminologyRequestConfig` to have a terminologyServerUrl as the FHIR Terminology server URL to fetch terminology from.

