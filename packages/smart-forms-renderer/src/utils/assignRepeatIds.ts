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
import { isRepeatItemAndNotCheckbox } from './qItem';
import { generateNewRepeatId } from './repeatId';

/**
 * Give every repeat instance in a QuestionnaireResponse a stable id, so the renderer can tell
 * instances apart by identity rather than by position:
 * - each instance of a repeating group gets an `item.id`
 * - each answer of a repeating question (rendered as a RepeatItem) gets an `answer.id`
 *
 * Existing ids are kept, so running this again on its own output changes nothing. An id that is
 * already used is replaced, so ids stay unique: an instance id must be unique across the whole
 * response (nested instances under different parents included - `appliedInstanceIds` on calculated
 * expressions relies on this), and an answer id among the answers of its item.
 *
 * The response is not mutated. Only the objects on the path to an assigned id are copied, and if
 * no id is assigned the same response object is returned.
 *
 * The ids are internal to the renderer - `getResponse()` removes them via `removeInternalIdsFromResponse()`.
 *
 * @author Leonie Dickson
 */
export function assignRepeatIds(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse
): QuestionnaireResponse {
  if (!questionnaire.item || !questionnaireResponse.item) {
    return questionnaireResponse;
  }

  const updatedItems = assignRepeatIdsToItems(
    questionnaire.item,
    questionnaireResponse.item,
    new Set<string>()
  );
  return updatedItems === questionnaireResponse.item
    ? questionnaireResponse
    : { ...questionnaireResponse, item: updatedItems };
}

/**
 * Returns the same array if nothing in it changed.
 */
function assignRepeatIdsToItems(
  qItems: QuestionnaireItem[],
  qrItems: QuestionnaireResponseItem[],
  usedInstanceIds: Set<string>
): QuestionnaireResponseItem[] {
  const qItemsByLinkId = new Map(qItems.map((qItem) => [qItem.linkId, qItem]));

  let changed = false;
  const updatedQrItems = qrItems.map((qrItem) => {
    const qItem = qItemsByLinkId.get(qrItem.linkId);
    if (!qItem) {
      return qrItem;
    }

    const updatedQrItem = assignRepeatIdsToItem(qItem, qrItem, usedInstanceIds);
    if (updatedQrItem !== qrItem) {
      changed = true;
    }
    return updatedQrItem;
  });

  return changed ? updatedQrItems : qrItems;
}

/**
 * Returns the same item if nothing in it changed.
 */
function assignRepeatIdsToItem(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem,
  usedInstanceIds: Set<string>
): QuestionnaireResponseItem {
  let updatedQrItem = qrItem;

  // Instance of a repeating group
  if (qItem.type === 'group' && qItem.repeats) {
    if (!qrItem.id || usedInstanceIds.has(qrItem.id)) {
      updatedQrItem = { ...updatedQrItem, id: generateNewRepeatId(qItem.linkId) };
    }
    usedInstanceIds.add(updatedQrItem.id as string);
  }

  // Child items
  if (qItem.item && qrItem.item) {
    const updatedChildItems = assignRepeatIdsToItems(qItem.item, qrItem.item, usedInstanceIds);
    if (updatedChildItems !== qrItem.item) {
      updatedQrItem = { ...updatedQrItem, item: updatedChildItems };
    }
  }

  // Answers - ids for the answers of a repeating question, plus any child items nested in answers
  if (qrItem.answer) {
    const updatedAnswers = assignRepeatIdsToAnswers(qItem, qrItem.answer, usedInstanceIds);
    if (updatedAnswers !== qrItem.answer) {
      updatedQrItem = { ...updatedQrItem, answer: updatedAnswers };
    }
  }

  return updatedQrItem;
}

/**
 * Returns the same array if nothing in it changed.
 */
function assignRepeatIdsToAnswers(
  qItem: QuestionnaireItem,
  answers: QuestionnaireResponseItemAnswer[],
  usedInstanceIds: Set<string>
): QuestionnaireResponseItemAnswer[] {
  const answersNeedIds = qItem.type !== 'group' && isRepeatItemAndNotCheckbox(qItem);
  const usedAnswerIds = new Set<string>();

  let changed = false;
  const updatedAnswers = answers.map((answer) => {
    let updatedAnswer = answer;

    if (answersNeedIds) {
      if (!answer.id || usedAnswerIds.has(answer.id)) {
        updatedAnswer = { ...updatedAnswer, id: generateNewRepeatId(qItem.linkId) };
      }
      usedAnswerIds.add(updatedAnswer.id as string);
    }

    if (qItem.item && answer.item) {
      const updatedChildItems = assignRepeatIdsToItems(qItem.item, answer.item, usedInstanceIds);
      if (updatedChildItems !== answer.item) {
        updatedAnswer = { ...updatedAnswer, item: updatedChildItems };
      }
    }

    if (updatedAnswer !== answer) {
      changed = true;
    }
    return updatedAnswer;
  });

  return changed ? updatedAnswers : answers;
}
