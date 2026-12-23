import type {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer
} from 'fhir/r4';
import type { ComputedQRItemUpdates } from '../interfaces/computedUpdates.interface';
import { updateQuestionnaireResponse } from './genericRecursive';
import { getQrItemsIndex, mapQItemsIndex } from './mapItem';
import { createEmptyQrGroup, createEmptyQrItem, updateQrItemsInGroup } from './qrItem';

export function applyComputedUpdates(
  questionnaire: Questionnaire,
  updatedResponse: QuestionnaireResponse,
  computedUpdates: ComputedQRItemUpdates
): QuestionnaireResponse {
  if (Object.keys(computedUpdates).length === 0) {
    return updatedResponse;
  }

  return updateQuestionnaireResponse(
    questionnaire,
    updatedResponse,
    applyComputedUpdateRecursive,
    computedUpdates
  );
}

// Recursive function to apply updates for each item (and its children if applicable)
function applyComputedUpdateRecursive(
  qItem: QuestionnaireItem,
  qrItemOrItems: QuestionnaireResponseItem | QuestionnaireResponseItem[] | null,
  computedUpdates: ComputedQRItemUpdates
): QuestionnaireResponseItem | QuestionnaireResponseItem[] | null {
  // For repeat groups
  const hasMultipleAnswers = Array.isArray(qrItemOrItems);
  if (hasMultipleAnswers) {
    // Process repeating groups: Apply updates to each item in the group
    return applyComputedUpdateFromRepeatGroup(qItem, qrItemOrItems, computedUpdates);
  }

  // At this point qrItemOrItems is a single QuestionnaireResponseItem
  const qrItem = qrItemOrItems;

  // Process items with child items
  const childQItems = qItem.item ?? [];
  if (childQItems.length > 0) {
    // A question nests its child items within each answer (answer[].item)
    if (qItem.type !== 'group') {
      return constructQuestionWithChildItems(qItem, qrItem, computedUpdates);
    }

    applyComputedUpdatesToChildItems(
      qItem,
      qrItem ?? structuredClone(createEmptyQrGroup(qItem)),
      computedUpdates
    );

    return constructGroupItem(qItem, qrItem, computedUpdates);
  }

  // If it's a single item with no children, apply the computed update
  return constructSingleItem(qItem, qrItem, computedUpdates);
}

/**
 * Apply computed updates to the child items in qrGroup.item, given the child items of qItem.
 * qrGroup is updated in place.
 */
function applyComputedUpdatesToChildItems(
  qItem: QuestionnaireItem,
  qrGroup: QuestionnaireResponseItem,
  computedUpdates: ComputedQRItemUpdates
): void {
  const childQItems = qItem.item ?? [];
  const childQrItems = qrGroup.item ?? [];
  const indexMap = mapQItemsIndex(qItem);
  const qrItemsByIndex = getQrItemsIndex(childQItems, childQrItems, indexMap);

  // Iterate child items
  for (const [index, childQItem] of childQItems.entries()) {
    const childQRItemOrItems = qrItemsByIndex[index];

    const updatedChildQRItemOrItems = applyComputedUpdateRecursive(
      childQItem,
      childQRItemOrItems ?? null,
      computedUpdates
    );

    // Update QR items in repeating group
    if (Array.isArray(updatedChildQRItemOrItems)) {
      if (updatedChildQRItemOrItems.length > 0) {
        updateQrItemsInGroup(
          null,
          {
            linkId: childQItem.linkId,
            qrItems: updatedChildQRItemOrItems
          },
          qrGroup,
          indexMap
        );
      }
      continue;
    }

    // Update QR items in non-repeating group
    const updatedChildQRItem = updatedChildQRItemOrItems;
    if (updatedChildQRItem) {
      updateQrItemsInGroup(updatedChildQRItem, null, qrGroup, indexMap);
      continue;
    }

    // Update QR items where updatedChildQRItem is null
    if (updatedChildQRItem === null) {
      updateQrItemsInGroup(createEmptyQrItem(childQItem, undefined), null, qrGroup, indexMap);
    }
  }
}

/**
 * Apply computed updates to a question with child items. The child items nested within each answer
 * are updated first. Then the question's own computed update, if any, replaces its answer values
 * but keeps the child items: answer n of the update takes the child items of answer n. If the update
 * clears the question, its child items are kept in an answer without a value.
 *
 * qrItem and its answers are not mutated.
 */
function constructQuestionWithChildItems(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem | null,
  computedUpdates: ComputedQRItemUpdates
): QuestionnaireResponseItem | null {
  if (!qrItem) {
    return constructSingleItem(qItem, qrItem, computedUpdates);
  }

  // Update the child items nested within each answer
  const answers: QuestionnaireResponseItemAnswer[] = (qrItem.answer ?? []).map((answer) => {
    if (!answer.item) {
      return answer;
    }

    const answerGroup: QuestionnaireResponseItem = {
      linkId: qItem.linkId,
      item: structuredClone(answer.item)
    };
    applyComputedUpdatesToChildItems(qItem, answerGroup, computedUpdates);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { item, ...answerWithoutItem } = answer;
    const updatedChildQrItems = answerGroup.item ?? [];
    return updatedChildQrItems.length > 0
      ? { ...answerWithoutItem, item: updatedChildQrItems }
      : answerWithoutItem;
  });

  const computedUpdate = computedUpdates[qItem.linkId];

  // No computed update, keep the question's answers
  if (computedUpdate === undefined) {
    return { ...qrItem, ...(answers.length > 0 && { answer: answers }) };
  }

  // Replace the answer values, keeping the child items of each answer
  const newAnswers = (computedUpdate?.answer ?? []).map((answer, index) =>
    answers[index]?.item ? { ...answer, item: answers[index].item } : answer
  );

  // The computed update clears the question - keep its child items in an answer without a value
  if (newAnswers.length === 0 && answers[0]?.item) {
    newAnswers.push({ item: answers[0].item });
  }

  if (newAnswers.length === 0) {
    return null;
  }

  return { linkId: qItem.linkId, text: qItem.text, answer: newAnswers };
}

function applyComputedUpdateFromRepeatGroup(
  qItem: QuestionnaireItem,
  qrItems: QuestionnaireResponseItem[],
  computedUpdates: ComputedQRItemUpdates
) {
  if (!qItem.item) {
    return [];
  }

  return qrItems
    .flatMap((childQrItem) => applyComputedUpdateRecursive(qItem, childQrItem, computedUpdates))
    .filter((childQRItem): childQRItem is QuestionnaireResponseItem => !!childQRItem);
}

function constructGroupItem(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem | null,
  computedUpdates: ComputedQRItemUpdates
): QuestionnaireResponseItem | null {
  const computedUpdate = computedUpdates[qItem.linkId];

  // If group item has an existing answer, do not overwrite it with computed update
  if (qrItem?.answer && qrItem?.answer.length > 0) {
    return qrItem ?? null;
  }

  // No computed update, return the existing item
  if (computedUpdate === undefined) {
    return qrItem ?? null;
  }

  // If computed update is null, remove the item
  if (computedUpdate === null) {
    return null;
  }

  // If computed update is present, update the item
  if (qrItem) {
    return {
      ...qrItem,
      answer: computedUpdate.answer
    };
  }

  return {
    linkId: qItem.linkId,
    text: qItem.text,
    answer: computedUpdate.answer
  };
}

function constructSingleItem(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem | null,
  computedUpdates: ComputedQRItemUpdates
): QuestionnaireResponseItem | null {
  const computedUpdate = computedUpdates[qItem.linkId];
  // No computed update, return the existing item
  if (computedUpdate === undefined) {
    return qrItem ?? null;
  }

  // If computed update is null, remove the item
  if (computedUpdate === null) {
    return null;
  }

  // If computed update is present, update the item
  return {
    linkId: qItem.linkId,
    text: qItem.text,
    answer: computedUpdate.answer
  };
}
