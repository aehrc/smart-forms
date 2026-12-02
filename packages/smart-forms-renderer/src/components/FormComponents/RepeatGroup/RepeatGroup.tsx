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

import React, { useState } from 'react';
import type {
  PropsWithParentIsReadOnlyAttribute,
  PropsWithParentIsRepeatGroupAttribute,
  PropsWithParentStylesAttribute,
  PropsWithQrRepeatGroupChangeHandler
} from '../../../interfaces/renderProps.interface';
import type { QuestionnaireItem, QuestionnaireResponseItem } from 'fhir/r4';
import useInitialiseRepeatGroups from '../../../hooks/useInitialiseRepeatGroups';
import { useQuestionnaireStore } from '../../../stores';
import RepeatGroupView from './RepeatGroupView';
import { qrItemHasItemsOrAnswer } from '../../../utils/manageForm';
import { generateNewRepeatId } from '../../../utils/repeatId';

interface RepeatGroupProps
  extends PropsWithQrRepeatGroupChangeHandler,
    PropsWithParentIsReadOnlyAttribute,
    PropsWithParentIsRepeatGroupAttribute,
    PropsWithParentStylesAttribute {
  qItem: QuestionnaireItem;
  qrItems: QuestionnaireResponseItem[];
  groupCardElevation: number;
}

/**
 * Main component to render a repeating, group Questionnaire item.
 * Store and manages the state of multiple instances of GroupItem in a repeating group.
 *
 * @author Sean Fong
 */
function RepeatGroup(props: RepeatGroupProps) {
  const {
    qItem,
    qrItems,

    groupCardElevation,
    parentIsReadOnly,
    onQrRepeatGroupChange,
    parentStyles
  } = props;

  const mutateRepeatEnableWhenItems = useQuestionnaireStore.use.mutateRepeatEnableWhenItems();

  const initialRepeatGroups = useInitialiseRepeatGroups(qItem.linkId, qrItems);

  const [repeatGroups, setRepeatGroups] = useState(initialRepeatGroups);

  function handleAnswerChange(newQrItem: QuestionnaireResponseItem, index: number) {
    // If the change leaves the repeat group instance with no items or answers (e.g. its last
    // answer was cleared), remove the instance entirely - same as the Remove Item button
    if (!qrItemHasItemsOrAnswer(newQrItem)) {
      handleRemoveItem(index);
      return;
    }

    const updatedRepeatGroups = [...repeatGroups];

    if (newQrItem.item) {
      // The instance carries its row's id, so the row and the instance in the response share
      // one stable id
      updatedRepeatGroups[index].qrItem = {
        id: updatedRepeatGroups[index].id,
        linkId: newQrItem.linkId,
        text: newQrItem.text,
        item: newQrItem.item
      };
    }

    setRepeatGroups(updatedRepeatGroups);

    onQrRepeatGroupChange({
      linkId: qItem.linkId,
      qrItems: updatedRepeatGroups.flatMap((singleGroup) =>
        singleGroup.qrItem ? [structuredClone(singleGroup.qrItem)] : []
      )
    });
  }

  function handleRemoveItem(index: number) {
    const updatedRepeatGroups = [...repeatGroups];
    updatedRepeatGroups.splice(index, 1);

    const newLastItemIndex = repeatGroups.length;
    mutateRepeatEnableWhenItems(qItem.linkId, newLastItemIndex, 'remove');

    if (updatedRepeatGroups.length === 0) {
      mutateRepeatEnableWhenItems(qItem.linkId, 0, 'add');
      updatedRepeatGroups.push({ id: generateNewRepeatId(qItem.linkId), qrItem: null });
    }

    setRepeatGroups(updatedRepeatGroups);

    onQrRepeatGroupChange({
      linkId: qItem.linkId,
      qrItems: updatedRepeatGroups.flatMap((singleGroup) =>
        singleGroup.qrItem ? [structuredClone(singleGroup.qrItem)] : []
      )
    });
  }

  function handleAddItem() {
    const newLastItemIndex = repeatGroups.length;
    mutateRepeatEnableWhenItems(qItem.linkId, newLastItemIndex, 'add');
    setRepeatGroups([
      ...repeatGroups,
      {
        id: generateNewRepeatId(qItem.linkId),
        qrItem: null
      }
    ]);
  }

  return (
    <RepeatGroupView
      qItem={qItem}
      repeatGroups={repeatGroups}
      groupCardElevation={groupCardElevation}
      parentIsReadOnly={parentIsReadOnly}
      onAnswerChange={handleAnswerChange}
      onAddItem={handleAddItem}
      onRemoveItem={handleRemoveItem}
      parentStyles={parentStyles}
    />
  );
}

export default RepeatGroup;
