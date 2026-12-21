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

import type { QuestionnaireItem, QuestionnaireResponseItem } from 'fhir/r4';
import { mapQItemsIndex } from '../../../utils/mapItem';
import type {
  PropsWithIsRepeatedAttribute,
  PropsWithParentIsReadOnlyAttribute,
  PropsWithQrRepeatGroupChangeHandler
} from '../../../interfaces/renderProps.interface';
import useReadOnly from '../../../hooks/useReadOnly';
import GroupTableView from './GroupTableView';
import type { GroupTableRowModel } from '../../../interfaces/groupTable.interface';
import { getGroupTableItemsToUpdate } from '../../../utils/groupTable';
import { qrItemHasItemsOrAnswer } from '../../../utils/manageForm';
import { flushSync } from 'react-dom';
import { generateExistingRepeatId, generateNewRepeatId } from '../../../utils/repeatId';
import type { RepeatRowsState } from '../../../utils/repeatRows';
import { emptyRepeatRowsState, getRepeatRows, getRepeatRowsState } from '../../../utils/repeatRows';
import {
  applyCalculatedValuesToInstance,
  getChangedInstanceCalculatedLinkIds
} from '../../../utils/calculatedExpression';
import { isItemHidden } from '../../../utils/qItem';
import { useQuestionnaireStore, useRendererConfigStore } from '../../../stores';
import { getColumnWidth } from '../../../utils/extensions';
import { calculateColumnWidths } from '../../../utils/columnWidth';
import { useResizeColumns } from '../../../hooks/useResizeColumns';

interface GroupTableProps
  extends PropsWithQrRepeatGroupChangeHandler,
    PropsWithIsRepeatedAttribute,
    PropsWithParentIsReadOnlyAttribute {
  qItem: QuestionnaireItem;
  qrItems: QuestionnaireResponseItem[];
  groupCardElevation: number;
  parentStyles?: Record<string, string>;
}

/**
 * The rows the user has unselected, by row id, with each row's content (null for a blank row).
 * Unselected rows are left out of the QuestionnaireResponse, so their content is only kept here.
 */
type UnselectedRows = Record<string, QuestionnaireResponseItem | null>;

function createBlankRow(id: string, linkId: string): QuestionnaireResponseItem {
  return { id, linkId };
}

function withoutRow(unselectedRows: UnselectedRows, id: string): UnselectedRows {
  return Object.fromEntries(Object.entries(unselectedRows).filter(([rowId]) => rowId !== id));
}

function getSelectedIds(rows: GroupTableRowModel[], unselectedRows: UnselectedRows): string[] {
  return rows.flatMap((row) => (row.id in unselectedRows ? [] : [row.id]));
}

/**
 * Main component to render a Group Table (gtable) Questionnaire item.
 * @see {@link https://hl7.org/fhir/extensions/CodeSystem-questionnaire-item-control.html}
 *
 * Selected rows show their instance from the QuestionnaireResponse, matched by id, so answers
 * changed outside the component (e.g. by a calculatedExpression) show up. Local state keeps the order
 * of the rows, the blank rows added with "Add Row" and the unselected rows, which are not in the
 * QuestionnaireResponse. Calculated values are written into unselected rows here when they change,
 * as the calculation engine only writes into the QuestionnaireResponse.
 *
 * A non-repeating gtable has a single row, its group item, which has no id.
 *
 * @author Sean Fong
 */
function GroupTable(props: GroupTableProps) {
  const {
    qItem,
    qrItems,

    groupCardElevation,
    isRepeated,
    parentIsReadOnly,
    parentStyles,
    onQrRepeatGroupChange
  } = props;

  const enableWhenIsActivated = useQuestionnaireStore.use.enableWhenIsActivated();
  const enableWhenItems = useQuestionnaireStore.use.enableWhenItems();
  const enableWhenExpressions = useQuestionnaireStore.use.enableWhenExpressions();
  const calculatedExpressions = useQuestionnaireStore.use.calculatedExpressions();
  const enableWhenAsReadOnly = useRendererConfigStore.use.enableWhenAsReadOnly();

  // A non-repeating gtable's group item has no id, so its row always gets the same id - otherwise
  // the row would remount (and lose focus) when its first answer reaches the QuestionnaireResponse
  function createRowId() {
    return isRepeated
      ? generateNewRepeatId(qItem.linkId)
      : generateExistingRepeatId(qItem.linkId, 0);
  }

  const [rowsState, setRowsState] = useState<RepeatRowsState>(emptyRepeatRowsState);
  const [unselectedRows, setUnselectedRows] = useState<UnselectedRows>({});
  const [emptyRowId] = useState(createRowId);

  const tableRows: GroupTableRowModel[] = useMemo(
    () =>
      getRepeatRows(
        rowsState,
        qrItems,
        emptyRowId,
        (id) => unselectedRows[id] ?? createBlankRow(id, qItem.linkId)
      ).map((row, index) => ({
        // Instances get their id from the store; the index-based id is for a non-repeating gtable's
        // group item, which has none
        id: row.id ?? generateExistingRepeatId(qItem.linkId, index),
        qrItem: qrItemHasItemsOrAnswer(row) ? row : null
      })),
    [rowsState, qrItems, emptyRowId, unselectedRows, qItem.linkId]
  );

  const selectedIds = useMemo(
    () => getSelectedIds(tableRows, unselectedRows),
    [tableRows, unselectedRows]
  );

  // The latest rows, for the event handlers. A field sends its change after a debounce, using the
  // handler from the render it was created in - two changes close together would otherwise each
  // start from rows that are missing the other's change.
  // Set in a layout effect rather than during render, so a render React discards (e.g. in a
  // transition) can't leave them pointing at rows that were never shown. Handlers can't run between
  // the render and the layout effect.
  const latestTableRowsRef = useRef(tableRows);
  const latestUnselectedRowsRef = useRef(unselectedRows);
  const latestQrItemsRef = useRef(qrItems);
  useLayoutEffect(() => {
    latestTableRowsRef.current = tableRows;
    latestUnselectedRowsRef.current = unselectedRows;
    latestQrItemsRef.current = qrItems;
  }, [tableRows, unselectedRows, qrItems]);

  // Save the order of the rows, which are blank and which are unselected
  function saveRows(updatedTableRows: GroupTableRowModel[], updatedUnselectedRows: UnselectedRows) {
    const rowIds = new Set(updatedTableRows.map((row) => row.id));
    const keptUnselectedRows = Object.fromEntries(
      Object.entries(updatedUnselectedRows).filter(([id]) => rowIds.has(id))
    );

    latestTableRowsRef.current = updatedTableRows;
    latestUnselectedRowsRef.current = keptUnselectedRows;
    setUnselectedRows(keptUnselectedRows);
    setRowsState(
      getRepeatRowsState(
        updatedTableRows.map(({ id, qrItem }) => ({ ...(qrItem ?? { linkId: qItem.linkId }), id })),
        latestQrItemsRef.current,
        (row) => !(row.id && row.id in keptUnselectedRows) && qrItemHasItemsOrAnswer(row)
      )
    );
  }

  // Emit only selected rows with answers
  function emitRows(updatedTableRows: GroupTableRowModel[], updatedUnselectedRows: UnselectedRows) {
    onQrRepeatGroupChange({
      linkId: qItem.linkId,
      qrItems: getGroupTableItemsToUpdate(
        updatedTableRows,
        getSelectedIds(updatedTableRows, updatedUnselectedRows)
      )
    });
  }

  // Calculated values are only written into the QuestionnaireResponse, so write a changed value into
  // the unselected rows here - they show current values, and are up to date when selected again.
  // A layout effect, so an unselected row is never shown with the old value.
  const previousCalculatedExpressionsRef = useRef(calculatedExpressions);
  useLayoutEffect(() => {
    const previousCalculatedExpressions = previousCalculatedExpressionsRef.current;
    previousCalculatedExpressionsRef.current = calculatedExpressions;

    const changedLinkIds = getChangedInstanceCalculatedLinkIds(
      qItem,
      previousCalculatedExpressions,
      calculatedExpressions
    );
    if (changedLinkIds.length === 0) {
      return;
    }

    const updatedUnselectedRows = { ...latestUnselectedRowsRef.current };
    let isUpdated = false;
    for (const [id, qrItem] of Object.entries(updatedUnselectedRows)) {
      if (qrItem) {
        updatedUnselectedRows[id] = applyCalculatedValuesToInstance(
          qItem,
          qrItem,
          calculatedExpressions,
          changedLinkIds
        );
        isUpdated = true;
      }
    }
    if (!isUpdated) {
      return;
    }

    saveRows(
      latestTableRowsRef.current.map((row) =>
        row.id in updatedUnselectedRows
          ? { id: row.id, qrItem: updatedUnselectedRows[row.id] }
          : row
      ),
      updatedUnselectedRows
    );
    // saveRows only uses refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calculatedExpressions, qItem]);

  const qItemsIndexMap = useMemo(() => mapQItemsIndex(qItem), [qItem]);

  // Generate item labels as table headers
  const qItems = qItem.item;
  const visibleItemLabels: string[] = useMemo(
    () =>
      qItems
        ?.filter(
          (item) =>
            !isItemHidden(
              item,
              enableWhenIsActivated,
              enableWhenItems,
              enableWhenExpressions,
              enableWhenAsReadOnly
            )
        )
        .map((item) => item.text ?? '') ?? [],
    [enableWhenAsReadOnly, enableWhenExpressions, enableWhenIsActivated, enableWhenItems, qItems]
  );

  // Get visible label items
  const visibleLabelItems = useMemo(
    () =>
      qItems?.filter(
        (item) =>
          !isItemHidden(
            item,
            enableWhenIsActivated,
            enableWhenItems,
            enableWhenExpressions,
            enableWhenAsReadOnly
          )
      ) ?? [],
    [enableWhenAsReadOnly, enableWhenExpressions, enableWhenIsActivated, enableWhenItems, qItems]
  );

  // Table width ref and state
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const [tableWidth, setTableWidth] = useState(0);

  useResizeColumns(tableContainerRef, setTableWidth);

  // Build and calculate column widths
  const columnWidths = useMemo(
    () => visibleLabelItems.map((item) => getColumnWidth(item)),
    [visibleLabelItems]
  );

  const calculatedColumnWidths = useMemo(
    () => calculateColumnWidths(columnWidths, tableWidth),
    [columnWidths, tableWidth]
  );

  // Determine if the group table is readOnly
  const readOnly = useReadOnly(qItem, parentIsReadOnly);

  // Check if there are columns within the group table
  if (!qItems || qItems.length === 0) {
    return null;
  }

  // Event Handlers - rows are found by id, as they may have moved since the handler was created
  function handleRowChange(newQrRow: QuestionnaireResponseItem, id: string) {
    // If the change leaves the row with no items or answers (e.g. its last answer was
    // cleared), remove the row entirely - same as the Remove Item button
    if (!qrItemHasItemsOrAnswer(newQrRow)) {
      handleRemoveRow(id);
      return;
    }

    const updatedTableRows = [...latestTableRowsRef.current];
    const index = updatedTableRows.findIndex((row) => row.id === id);
    if (index === -1) {
      // The row has been removed, e.g. the rows were replaced from outside
      return;
    }

    // A repeat instance carries its row's id, so the row and the instance in the response share
    // one stable id. A non-repeating gtable's single group item gets no id.
    const qrItem: QuestionnaireResponseItem = {
      ...(isRepeated && { id }),
      linkId: newQrRow.linkId,
      text: newQrRow.text,
      item: newQrRow.item
    };
    updatedTableRows[index] = { id, qrItem };

    // An unselected row keeps its content here, as it is not in the QuestionnaireResponse
    const unselectedRows = latestUnselectedRowsRef.current;
    const updatedUnselectedRows =
      id in unselectedRows ? { ...unselectedRows, [id]: qrItem } : unselectedRows;

    saveRows(updatedTableRows, updatedUnselectedRows);
    emitRows(updatedTableRows, updatedUnselectedRows);
  }

  function handleRemoveRow(id: string) {
    let updatedTableRows = latestTableRowsRef.current.filter((row) => row.id !== id);
    const updatedUnselectedRows = withoutRow(latestUnselectedRowsRef.current, id);

    if (updatedTableRows.length === 0) {
      updatedTableRows = [{ id: createRowId(), qrItem: null }];
    }

    saveRows(updatedTableRows, updatedUnselectedRows);
    emitRows(updatedTableRows, updatedUnselectedRows);
  }

  function handleAddRow() {
    // The new row is blank, so the QuestionnaireResponse does not change
    saveRows(
      [...latestTableRowsRef.current, { id: createRowId(), qrItem: null }],
      latestUnselectedRowsRef.current
    );
  }

  function handleSelectAll() {
    // Unselect all if all are selected, otherwise select all
    const tableRows = latestTableRowsRef.current;
    const unselectedRows = latestUnselectedRowsRef.current;
    const allSelected = getSelectedIds(tableRows, unselectedRows).length === tableRows.length;
    const updatedUnselectedRows: UnselectedRows = allSelected
      ? Object.fromEntries(tableRows.map((row) => [row.id, row.qrItem]))
      : {};

    saveRows(tableRows, updatedUnselectedRows);
    emitRows(tableRows, updatedUnselectedRows);
  }

  function handleSelectRow(id: string) {
    const tableRows = latestTableRowsRef.current;
    const row = tableRows.find((tableRow) => tableRow.id === id);
    if (!row) {
      return;
    }

    const unselectedRows = latestUnselectedRowsRef.current;
    const updatedUnselectedRows =
      id in unselectedRows
        ? withoutRow(unselectedRows, id)
        : { ...unselectedRows, [id]: row.qrItem };

    saveRows(tableRows, updatedUnselectedRows);
    emitRows(tableRows, updatedUnselectedRows);
  }

  function handleReorderRows(reorderedRows: GroupTableRowModel[]) {
    // Take the new order from the drag, but each row's content from the latest rows - the dragged
    // rows are from the last render, so a change sent since then would be lost
    const latestRowsById = new Map(latestTableRowsRef.current.map((row) => [row.id, row]));
    const newTableRows = reorderedRows.map((row) => latestRowsById.get(row.id) ?? row);
    const unselectedRows = latestUnselectedRowsRef.current;

    // Prevent state batching when reordering to prevent view stuttering https://react.dev/reference/react-dom/flushSync
    flushSync(() => {
      saveRows(newTableRows, unselectedRows);
    });

    emitRows(newTableRows, unselectedRows);
  }

  return (
    <div ref={tableContainerRef} style={{ width: '100%' }}>
      <GroupTableView
        qItem={qItem}
        qItemsIndexMap={qItemsIndexMap}
        groupCardElevation={groupCardElevation}
        isRepeated={isRepeated}
        readOnly={readOnly}
        tableRows={tableRows}
        selectedIds={selectedIds}
        visibleItemLabels={visibleItemLabels}
        calculatedColumnWidths={calculatedColumnWidths}
        parentIsReadOnly={parentIsReadOnly}
        parentStyles={parentStyles}
        onAddRow={handleAddRow}
        onRowChange={handleRowChange}
        onRemoveRow={handleRemoveRow}
        onSelectRow={handleSelectRow}
        onSelectAll={handleSelectAll}
        onReorderRows={handleReorderRows}
      />
    </div>
  );
}

export default GroupTable;
