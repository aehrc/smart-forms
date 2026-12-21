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

import type {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer
} from 'fhir/r4';
import { updateQuestionnaireResponse } from './genericRecursive';
import { getQrItemsIndex, mapQItemsIndex } from './misc';

/**
 * Removes empty answers from a QuestionnaireResponse by recursively cleaning items.
 * Ensures the response only contains items with valid answers or child items.
 */
export function removeEmptyAnswersFromResponse(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse
): QuestionnaireResponse {
  return updateQuestionnaireResponse(
    questionnaire,
    questionnaireResponse,
    removeEmptyAnswersFromItemRecursive,
    null
  );
}

/**
 * Recursively go through the questionnaireResponse and remove qrItems whose qItems are empty in the form.
 * Cleans up nested and repeating groups for a valid response structure.
 *
 * @author Sean Fong
 */
export function removeEmptyAnswersFromItemRecursive(
  qItem: QuestionnaireItem,
  qrItemOrItems: QuestionnaireResponseItem | QuestionnaireResponseItem[] | null
): QuestionnaireResponseItem | QuestionnaireResponseItem[] | null {
  // Process repeating group items separately
  const hasMultipleAnswers = Array.isArray(qrItemOrItems);
  if (hasMultipleAnswers) {
    return removeEmptyAnswersFromRepeatGroup(qItem, qrItemOrItems);
  }

  // At this point, qrItemOrItems is a single QuestionnaireResponseItem
  const qrItem = qrItemOrItems;

  // If QR item is null, return null
  if (qrItem === null) {
    return null;
  }

  // If QR item don't have either item.item and item.answer, return null
  if (!qrItemHasItemsOrAnswer(qrItem)) {
    return null;
  }

  // Groups nest their child items within item.item
  const updatedChildQrItems = removeEmptyAnswersFromChildItems(qItem, qrItem.item ?? []);

  // Questions nest their child items within each answer (answer[].item)
  const answers = qrItem.answer?.map((answer) =>
    removeEmptyAnswersFromAnswerChildItems(qItem, answer)
  );

  // Construct updated qrItem
  return removeEmptyAnswersFromItem(
    qItem,
    { ...qrItem, ...(answers && { answer: answers }) },
    updatedChildQrItems
  );
}

/**
 * Remove empty answers from the child items of a qrItem, given the child items of its qItem.
 */
function removeEmptyAnswersFromChildItems(
  qItem: QuestionnaireItem,
  childQrItems: QuestionnaireResponseItem[]
): QuestionnaireResponseItem[] {
  const childQItems = qItem.item ?? [];
  const updatedChildQrItems: QuestionnaireResponseItem[] = [];
  if (childQItems.length === 0 || childQrItems.length === 0) {
    return updatedChildQrItems;
  }

  const indexMap = mapQItemsIndex(qItem);
  const qrItemsByIndex = getQrItemsIndex(childQItems, childQrItems, indexMap);

  // Iterate child items
  for (const [index, childQItem] of childQItems.entries()) {
    const childQRItemOrItems = qrItemsByIndex[index];

    const updatedChildQRItemOrItems = removeEmptyAnswersFromItemRecursive(
      childQItem,
      childQRItemOrItems ?? null
    );

    if (Array.isArray(updatedChildQRItemOrItems)) {
      if (updatedChildQRItemOrItems.length > 0) {
        updatedChildQrItems.push(...updatedChildQRItemOrItems);
      }
      continue;
    }

    if (updatedChildQRItemOrItems) {
      updatedChildQrItems.push(updatedChildQRItemOrItems);
    }
  }

  return updatedChildQrItems;
}

/**
 * Remove empty answers from the child items nested within an answer.
 * The item property is removed from the answer if no child items remain.
 */
function removeEmptyAnswersFromAnswerChildItems(
  qItem: QuestionnaireItem,
  answer: QuestionnaireResponseItemAnswer
): QuestionnaireResponseItemAnswer {
  if (!answer.item) {
    return answer;
  }

  const { item, ...answerWithoutItem } = answer;
  const updatedChildQrItems = removeEmptyAnswersFromChildItems(qItem, item);

  return updatedChildQrItems.length > 0
    ? { ...answerWithoutItem, item: updatedChildQrItems }
    : answerWithoutItem;
}

function removeEmptyAnswersFromRepeatGroup(
  qItem: QuestionnaireItem,
  qrItems: QuestionnaireResponseItem[]
) {
  if (!qItem.item) {
    return [];
  }

  return qrItems
    .flatMap((childQrItem) => removeEmptyAnswersFromItemRecursive(qItem, childQrItem))
    .filter((childQRItem): childQRItem is QuestionnaireResponseItem => !!childQRItem);
}

function removeEmptyAnswersFromItem(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem | null,
  childQrItems: QuestionnaireResponseItem[]
): QuestionnaireResponseItem | null {
  if (!qrItem) {
    return null;
  }

  // Remove empty answers
  const updatedAnswers: QuestionnaireResponseItemAnswer[] =
    qrItem.answer?.filter((answer) => !isEmptyAnswer(answer)) ?? [];

  // Remove item if it has no answers and no children
  if (updatedAnswers.length === 0 && childQrItems.length === 0) {
    return null;
  }

  return {
    linkId: qItem.linkId,
    ...(qItem.text && { text: qItem.text }),
    ...(childQrItems.length > 0 && { item: childQrItems }),
    ...(updatedAnswers.length > 0 && { answer: updatedAnswers })
  };
}

/**
 * An answer is empty if it has an empty valueString, or if it has neither a value[x] nor child items.
 * An answer without a value but with child items is kept: R4 allows it (answer.value[x] is 0..1), and
 * it holds the child items of an unanswered question.
 * Child items are cleaned before this check, so an answer whose child items were all empty is removed.
 */
function isEmptyAnswer(answer: QuestionnaireResponseItemAnswer): boolean {
  if (!answer || answer.valueString === '') {
    return true;
  }

  const hasValue = Object.keys(answer).some((key) => key.startsWith('value'));
  const hasChildItems = !!answer.item && answer.item.length > 0;
  return !hasValue && !hasChildItems;
}

/**
 * Check if a QuestionnaireResponseItem has either an item or an answer property.
 * Used to determine if an item should be kept in the cleaned response.
 *
 * @author Sean Fong
 */
export function qrItemHasItemsOrAnswer(qrItem: QuestionnaireResponseItem): boolean {
  return (!!qrItem.item && qrItem.item.length > 0) || (!!qrItem.answer && qrItem.answer.length > 0);
}
