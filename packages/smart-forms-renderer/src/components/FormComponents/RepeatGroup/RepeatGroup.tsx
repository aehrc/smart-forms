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

import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  PropsWithParentIsReadOnlyAttribute,
  PropsWithParentIsRepeatGroupAttribute,
  PropsWithParentStylesAttribute,
  PropsWithQrRepeatGroupChangeHandler
} from '../../../interfaces/renderProps.interface';
import type { QuestionnaireItem, QuestionnaireResponseItem } from 'fhir/r4';
import type { RepeatGroupSingleModel } from '../../../interfaces/repeatGroup.interface';
import { useQuestionnaireStore } from '../../../stores';
import RepeatGroupView from './RepeatGroupView';
import { qrItemHasItemsOrAnswer } from '../../../utils/manageForm';
import { generateExistingRepeatId, generateNewRepeatId } from '../../../utils/repeatId';
import type { RepeatRowsState } from '../../../utils/repeatRows';
import { emptyRepeatRowsState, getRepeatRows, getRepeatRowsState } from '../../../utils/repeatRows';

interface RepeatGroupProps
  extends PropsWithQrRepeatGroupChangeHandler,
    PropsWithParentIsReadOnlyAttribute,
    PropsWithParentIsRepeatGroupAttribute,
    PropsWithParentStylesAttribute {
  qItem: QuestionnaireItem;
  qrItems: QuestionnaireResponseItem[];
  groupCardElevation: number;
}

// A blank instance has an id but no items
function createPlaceholderInstance(id: string, linkId: string): QuestionnaireResponseItem {
  return { id, linkId };
}

/**
 * Main component to render a repeating, group Questionnaire item.
 * Each instance shows an instance from the QuestionnaireResponse, matched by instance id, so answers
 * changed outside the component (e.g. by a calculatedExpression) show up. Local state only keeps the
 * order of the instances and the blank instances added with "Add Item", which are not in the
 * QuestionnaireResponse until they are filled in.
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

  const [rowsState, setRowsState] = useState<RepeatRowsState>(emptyRepeatRowsState);
  const [emptyRowId] = useState(() => generateNewRepeatId(qItem.linkId));

  const repeatGroups: RepeatGroupSingleModel[] = useMemo(
    () =>
      getRepeatRows(rowsState, qrItems, emptyRowId, (id) =>
        createPlaceholderInstance(id, qItem.linkId)
      ).map((instance, index) => ({
        // Instances get their id from the store; the index-based id is only a fallback
        id: instance.id ?? generateExistingRepeatId(qItem.linkId, index),
        qrItem: qrItemHasItemsOrAnswer(instance) ? instance : null
      })),
    [rowsState, qrItems, emptyRowId, qItem.linkId]
  );

  // The latest instances, for the event handlers. A field sends its change after a debounce, using
  // the handler from the render it was created in - two changes close together would otherwise each
  // start from instances that are missing the other's change.
  // Set in a layout effect rather than during render, so a render React discards (e.g. in a
  // transition) can't leave them pointing at instances that were never shown. Handlers can't run
  // between the render and the layout effect.
  const latestRepeatGroupsRef = useRef(repeatGroups);
  const latestQrItemsRef = useRef(qrItems);
  useLayoutEffect(() => {
    latestRepeatGroupsRef.current = repeatGroups;
    latestQrItemsRef.current = qrItems;
  }, [repeatGroups, qrItems]);

  function saveRowsState(updatedRepeatGroups: RepeatGroupSingleModel[]) {
    latestRepeatGroupsRef.current = updatedRepeatGroups;
    setRowsState(
      getRepeatRowsState(
        updatedRepeatGroups.map(
          ({ id, qrItem }) => qrItem ?? createPlaceholderInstance(id, qItem.linkId)
        ),
        latestQrItemsRef.current,
        qrItemHasItemsOrAnswer
      )
    );
  }

  // Save the order of the instances and which are blank, and emit only instances with answers -
  // blank instances are only kept in local state, so the QuestionnaireResponse has no empty instances
  function updateRepeatGroups(updatedRepeatGroups: RepeatGroupSingleModel[]) {
    saveRowsState(updatedRepeatGroups);
    onQrRepeatGroupChange({
      linkId: qItem.linkId,
      qrItems: updatedRepeatGroups.flatMap(({ id, qrItem }) =>
        qrItem ? [structuredClone({ ...qrItem, id })] : []
      )
    });
  }

  // Event Handlers - instances are found by id, as they may have moved since the handler was created
  function handleAnswerChange(newQrItem: QuestionnaireResponseItem, id: string) {
    // If the change leaves the repeat group instance with no items or answers (e.g. its last
    // answer was cleared), remove the instance entirely - same as the Remove Item button
    if (!qrItemHasItemsOrAnswer(newQrItem)) {
      handleRemoveItem(id);
      return;
    }

    const updatedRepeatGroups = [...latestRepeatGroupsRef.current];
    const index = updatedRepeatGroups.findIndex((repeatGroup) => repeatGroup.id === id);
    if (index === -1) {
      // The instance has been removed, e.g. the instances were replaced from outside
      return;
    }

    // The instance carries its row's id, so the row and the instance in the response share one
    // stable id
    updatedRepeatGroups[index] = {
      id,
      qrItem: { id, linkId: newQrItem.linkId, text: newQrItem.text, item: newQrItem.item }
    };

    updateRepeatGroups(updatedRepeatGroups);
  }

  function handleRemoveItem(id: string) {
    const removedIndex = latestRepeatGroupsRef.current.findIndex(
      (repeatGroup) => repeatGroup.id === id
    );
    if (removedIndex === -1) {
      // The instance has already been removed, e.g. the instances were replaced from outside
      return;
    }

    const updatedRepeatGroups = latestRepeatGroupsRef.current.filter(
      (repeatGroup) => repeatGroup.id !== id
    );

    mutateRepeatEnableWhenItems(qItem.linkId, removedIndex, 'remove');

    const isOnlyInstance = updatedRepeatGroups.length === 0;
    if (isOnlyInstance) {
      updatedRepeatGroups.push({ id: generateNewRepeatId(qItem.linkId), qrItem: null });
    }

    updateRepeatGroups(updatedRepeatGroups);

    if (isOnlyInstance) {
      // Must run after the response is updated, otherwise enableWhenExpressions of the blank instance
      // are evaluated against the answers of the removed instance
      mutateRepeatEnableWhenItems(qItem.linkId, 0, 'add');
    }
  }

  function handleAddItem() {
    // The new instance has no answers yet, so the QuestionnaireResponse does not change
    const newLastItemIndex = latestRepeatGroupsRef.current.length;
    mutateRepeatEnableWhenItems(qItem.linkId, newLastItemIndex, 'add');
    saveRowsState([
      ...latestRepeatGroupsRef.current,
      { id: generateNewRepeatId(qItem.linkId), qrItem: null }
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
