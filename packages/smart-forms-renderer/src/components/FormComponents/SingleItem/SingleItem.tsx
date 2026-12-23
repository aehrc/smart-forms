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

import React, { useCallback, useMemo } from 'react';
import type { QuestionnaireItem, QuestionnaireResponseItem } from 'fhir/r4';
import type {
  PropsWithFeedbackFromParentAttribute,
  PropsWithIsRepeatedAttribute,
  PropsWithIsTabledAttribute,
  PropsWithParentIsReadOnlyAttribute,
  PropsWithParentIsRepeatGroupAttribute,
  PropsWithParentStylesAttribute,
  PropsWithQrItemChangeHandler
} from '../../../interfaces/renderProps.interface';
import { useQuestionnaireStore } from '../../../stores';
import useHidden from '../../../hooks/useHidden';
import useReadOnly from '../../../hooks/useReadOnly';
import { shouldRenderNestedItems } from '../../../utils/extensions';
import SingleItemView from './SingleItemView';

interface SingleItemProps
  extends PropsWithQrItemChangeHandler,
    PropsWithIsRepeatedAttribute,
    PropsWithIsTabledAttribute,
    PropsWithParentIsReadOnlyAttribute,
    PropsWithParentIsRepeatGroupAttribute,
    PropsWithFeedbackFromParentAttribute,
    PropsWithParentStylesAttribute {
  qItem: QuestionnaireItem;
  qrItem: QuestionnaireResponseItem | null;
  groupCardElevation: number;
}

/**
 * Main component to render a repeating, non-group Questionnaire item.
 * Store and manages the state of multiple instances of SingleItem in a repeating item.
 *
 * @author Sean Fong
 */
function SingleItem(props: SingleItemProps) {
  const {
    qItem,
    qrItem,
    isRepeated = false,
    isTabled = false,
    groupCardElevation,
    parentIsReadOnly,
    feedbackFromParent,
    parentIsRepeatGroup,
    parentRepeatGroupIndex,
    parentStyles,
    onQrItemChange
  } = props;

  const updateEnableWhenItem = useQuestionnaireStore.use.updateEnableWhenItem();

  const handleQrItemChange = useCallback(
    (newQrItem: QuestionnaireResponseItem) => {
      updateEnableWhenItem(
        qItem.linkId,
        newQrItem.answer,
        parentIsRepeatGroup ? (parentRepeatGroupIndex ?? null) : null
      );

      onQrItemChange(carryChildItemsToNewAnswers(qrItem, newQrItem));
    },
    [
      qrItem,
      updateEnableWhenItem,
      qItem.linkId,
      parentIsRepeatGroup,
      parentRepeatGroupIndex,
      onQrItemChange
    ]
  );

  const handleQrItemChangeWithNestedItems = useCallback(
    (newQrItem: QuestionnaireResponseItem) => {
      const updatedQrItem = qrItem ? { ...qrItem, answer: newQrItem.answer } : newQrItem;
      onQrItemChange(updatedQrItem);
    },
    [qrItem, onQrItemChange]
  );

  const itemHasNestedItems = useMemo(
    () => !!qItem.item && qItem.item.length > 0 && shouldRenderNestedItems(qItem),
    [qItem]
  );

  const readOnly = useReadOnly(qItem, parentIsReadOnly, parentRepeatGroupIndex);
  const itemIsHidden = useHidden(qItem, parentRepeatGroupIndex);

  return (
    <SingleItemView
      qItem={qItem}
      qrItem={qrItem}
      itemIsHidden={itemIsHidden}
      itemHasNestedItems={itemHasNestedItems}
      isRepeated={isRepeated}
      isTabled={isTabled}
      groupCardElevation={groupCardElevation}
      parentIsReadOnly={readOnly}
      feedbackFromParent={feedbackFromParent}
      parentStyles={parentStyles}
      onQrItemChange={handleQrItemChange}
      onQrItemChangeWithNestedItems={handleQrItemChangeWithNestedItems}
    />
  );
}

export default SingleItem;

/**
 * A question nests its child items within its answer (answer[].item). The answer components emit a
 * qrItem without child items, so carry the child items of the current answer over to the new answer.
 *
 * Child items stored in item.item (from an older response) are moved into the answer. If the new
 * qrItem has no answer, the child items are kept in an answer without a value.
 */
function carryChildItemsToNewAnswers(
  qrItem: QuestionnaireResponseItem | null,
  newQrItem: QuestionnaireResponseItem
): QuestionnaireResponseItem {
  const existingAnswers = qrItem?.answer ?? [];
  const firstAnswerWithItems = existingAnswers.find((answer) => answer.item?.length);
  const legacyChildItems = qrItem?.item?.length ? qrItem.item : undefined;
  const matchingAnswer =
    existingAnswers.find((answer) => answer.id && answer.id === newQrItem.answer?.[0]?.id) ??
    firstAnswerWithItems;
  const childItems = matchingAnswer?.item ?? legacyChildItems;

  if (!childItems || childItems.length === 0) {
    return newQrItem;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { item, ...newQrItemWithoutItem } = newQrItem;
  const newAnswers = newQrItem.answer ?? [];
  return {
    ...newQrItemWithoutItem,
    answer:
      newAnswers.length > 0
        ? newAnswers.map((answer) => ({ ...answer, item: childItems }))
        : [{ item: childItems }]
  };
}
