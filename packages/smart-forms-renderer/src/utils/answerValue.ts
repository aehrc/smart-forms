/*
 * Copyright 2025 Commonwealth Scientific and Industrial Research
 * Organisation (CSIRO) ABN 41 687 119 230.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { QuestionnaireResponseItemAnswer } from 'fhir/r4';

export const answerValueKeys: (keyof QuestionnaireResponseItemAnswer)[] = [
  'valueBoolean',
  'valueDecimal',
  'valueInteger',
  'valueDate',
  'valueDateTime',
  'valueTime',
  'valueString',
  'valueUri',
  'valueAttachment',
  'valueCoding',
  'valueQuantity',
  'valueReference'
];

/**
 * Check if a QuestionnaireResponseItemAnswer has its own value[x]. Nested items (answer.item) do not count -
 * an answer that only holds a question's child items does not answer the question itself.
 * Use this to decide whether a question is answered (required validation, enableWhen 'exists').
 * Use answerHasValue() to decide whether an answer should be kept in the response.
 */
export function answerHasOwnValue(answer: QuestionnaireResponseItemAnswer): boolean {
  return answerValueKeys.some((key) => answer[key] !== undefined);
}
