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

import React, { useLayoutEffect, useRef, useState } from 'react';
import type {
  PropsWithParentIsReadOnlyAttribute,
  PropsWithQrItemChangeHandler
} from '../../../interfaces/renderProps.interface';
import type {
  QuestionnaireItem,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer
} from 'fhir/r4';
import { createEmptyQrItem } from '../../../utils/qrItem';
import { answerHasValue } from '../../../utils/manageForm';
import { FullWidthFormComponentBox } from '../../Box.styles';
import AddItemButton from './AddItemButton';
import { TransitionGroup } from 'react-transition-group';
import Collapse from '@mui/material/Collapse';
import ItemFieldGrid from '../ItemParts/ItemFieldGrid';
import useReadOnly from '../../../hooks/useReadOnly';
import { useQuestionnaireStore } from '../../../stores';
import { generateNewRepeatId } from '../../../utils/repeatId';
import type { RepeatRowsState } from '../../../utils/repeatRows';
import { emptyRepeatRowsState, getRepeatRows, getRepeatRowsState } from '../../../utils/repeatRows';
import ItemLabel from '../ItemParts/ItemLabel';
import Box from '@mui/material/Box';
import SingleItem from '../SingleItem/SingleItem';
import RemoveItemButton from './RemoveItemButton';

interface RepeatItemProps extends PropsWithQrItemChangeHandler, PropsWithParentIsReadOnlyAttribute {
  qItem: QuestionnaireItem;
  qrItem: QuestionnaireResponseItem | null;
  groupCardElevation: number;
}

// A blank row has an id but no value
function createPlaceholderAnswer(id: string): QuestionnaireResponseItemAnswer {
  return { id };
}

/**
 * Main component to render a repeating, non-group Questionnaire item.
 * Each row shows an answer from the QuestionnaireResponse, matched by answer id, so answers changed
 * outside the component (e.g. by a calculatedExpression) are shown and kept. Blank rows are not in the
 * QuestionnaireResponse, so local state keeps them as placeholders along with the row order.
 *
 * @author Sean Fong
 */
function RepeatItem(props: RepeatItemProps) {
  const { qItem, qrItem, groupCardElevation, parentIsReadOnly, onQrItemChange } = props;

  const onFocusLinkId = useQuestionnaireStore.use.onFocusLinkId();

  const readOnly = useReadOnly(qItem, parentIsReadOnly);

  const [rowsState, setRowsState] = useState<RepeatRowsState>(emptyRepeatRowsState);
  const [emptyRowId] = useState(() => generateNewRepeatId(qItem.linkId));

  const answers = qrItem?.answer ?? [];
  const repeatAnswers = getRepeatRows(rowsState, answers, emptyRowId, createPlaceholderAnswer);

  // The latest rows, for the event handlers. A field sends its change after a debounce, using the
  // handler from the render it was created in - two changes close together (e.g. clearing two rows
  // quickly) would otherwise each start from rows that are missing the other's change.
  // Set in a layout effect rather than during render, so a render React discards (e.g. in a
  // transition) can't leave them pointing at rows that were never shown. Handlers can't run between
  // the render and the layout effect.
  const latestRowsRef = useRef(repeatAnswers);
  const latestAnswersRef = useRef(answers);
  useLayoutEffect(() => {
    latestRowsRef.current = repeatAnswers;
    latestAnswersRef.current = answers;
  });

  // Keep the rows locally and emit only answers with values - blank rows stay in local state so the
  // QuestionnaireResponse is not polluted with value-less stub answers e.g. { id: answerKey }
  function updateRows(updatedRepeatAnswers: QuestionnaireResponseItemAnswer[]) {
    latestRowsRef.current = updatedRepeatAnswers;
    setRowsState(
      getRepeatRowsState(updatedRepeatAnswers, latestAnswersRef.current, answerHasValue)
    );
    onQrItemChange({
      ...createEmptyQrItem(qItem, undefined),
      answer: updatedRepeatAnswers.filter((repeatAnswer) => answerHasValue(repeatAnswer))
    });
  }

  // Event Handlers - rows are found by id, as they may have moved since the handler was created
  function handleAnswerChange(newQrItem: QuestionnaireResponseItem, rowId: string | undefined) {
    const updatedRepeatAnswers = [...latestRowsRef.current];
    const index = updatedRepeatAnswers.findIndex((row) => row.id === rowId);
    if (index === -1) {
      // The row has been removed, e.g. its calculated answer was replaced
      return;
    }

    // Editing a calculated answer gives it a new id (see getQRItemId), which becomes the row's id
    const id = rowId ?? generateNewRepeatId(qItem.linkId);
    const newAnswer = newQrItem.answer?.[0];
    updatedRepeatAnswers[index] =
      newAnswer && answerHasValue(newAnswer) ? { ...newAnswer, id: newAnswer.id ?? id } : { id };

    updateRows(updatedRepeatAnswers);
  }

  function handleRemoveItem(rowId: string | undefined) {
    const updatedRepeatAnswers = latestRowsRef.current.filter((row) => row.id !== rowId);

    if (updatedRepeatAnswers.length === 0) {
      updatedRepeatAnswers.push({ id: generateNewRepeatId(qItem.linkId) });
    }

    updateRows(updatedRepeatAnswers);
  }

  function handleAddItem() {
    // The new row has no value yet, so the QuestionnaireResponse does not change
    const updatedRepeatAnswers = [
      ...latestRowsRef.current,
      { id: generateNewRepeatId(qItem.linkId) }
    ];
    latestRowsRef.current = updatedRepeatAnswers;
    setRowsState(
      getRepeatRowsState(updatedRepeatAnswers, latestAnswersRef.current, answerHasValue)
    );
  }

  return (
    <FullWidthFormComponentBox
      data-test="q-item-repeat-box"
      data-linkid={qItem.linkId}
      data-label={qItem.text}
      onClick={() => onFocusLinkId(qItem.linkId)}
      sx={{ maxWidth: 'none' }}>
      <TransitionGroup>
        {repeatAnswers.map((answer, index) => {
          const repeatAnswerQrItem = createEmptyQrItem(qItem, answer.id);
          repeatAnswerQrItem.answer = [answer];

          return (
            <Collapse key={answer.id} timeout={200}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                <Box
                  sx={(theme) => ({
                    flex: '1 1 0',
                    minWidth: 0,
                    maxWidth: `calc(${theme.breakpoints.values.lg}px - 100px)`
                  })}>
                  <ItemFieldGrid
                    qItem={qItem}
                    readOnly={readOnly}
                    labelChildren={
                      index === 0 ? <ItemLabel qItem={qItem} readOnly={readOnly} /> : undefined
                    }
                    fieldChildren={
                      <SingleItem
                        qItem={qItem}
                        qrItem={repeatAnswerQrItem}
                        isRepeated={qItem.repeats ?? false}
                        isTabled={false}
                        groupCardElevation={groupCardElevation}
                        parentIsReadOnly={parentIsReadOnly}
                        onQrItemChange={(newQrItem) => handleAnswerChange(newQrItem, answer.id)}
                      />
                    }
                  />
                </Box>
                <Box sx={{ ml: 'auto' }}>
                  <RemoveItemButton
                    answer={answer}
                    numOfRepeatAnswers={repeatAnswers.length}
                    readOnly={readOnly}
                    onRemoveAnswer={() => handleRemoveItem(answer.id)}
                  />
                </Box>
              </Box>
            </Collapse>
          );
        })}
      </TransitionGroup>

      <AddItemButton repeatAnswers={repeatAnswers} readOnly={readOnly} onAddItem={handleAddItem} />
    </FullWidthFormComponentBox>
  );
}

export default RepeatItem;
