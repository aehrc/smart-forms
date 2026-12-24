/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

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

import { jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import type { QuestionnaireItem } from 'fhir/r4';
import React from 'react';

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: (props: { children?: React.ReactNode }) => <>{props.children}</>
}));
jest.mock('react-dnd', () => ({
  __esModule: true,
  useDrop: () => [{ isOver: false, canDrop: false }, jest.fn()]
}));
jest.mock('react-dnd-html5-backend', () => ({
  __esModule: true,
  NativeTypes: { FILE: '__NATIVE_FILE__' }
}));

import ChoiceRadioAnswerValueSetFields from '../components/FormComponents/ChoiceItems/ChoiceRadioAnswerValueSetFields';

const valueSetUrl = 'https://example.org/fhir/ValueSet/example';

const qItem: QuestionnaireItem = {
  linkId: 'example',
  text: 'Example question',
  type: 'choice',
  answerValueSet: valueSetUrl
};

describe('ChoiceRadioAnswerValueSetFields', () => {
  it('shows a clinician-friendly message without the ValueSet URL when terminology loading fails', () => {
    const { container } = render(
      <ChoiceRadioAnswerValueSetFields
        qItem={qItem}
        options={[]}
        valueRadio={null}
        feedback=""
        readOnly={false}
        expressionUpdated={false}
        answerOptionsToggleExpressionsMap={new Map()}
        terminologyError={{ error: new Error('Request failed'), answerValueSet: valueSetUrl }}
        isTabled={false}
        onCheckedChange={jest.fn()}
        onClear={jest.fn()}
      />
    );

    expect(screen.getByText('Unable to load the options for this question right now')).toBeTruthy();
    expect(container.textContent).not.toContain(valueSetUrl);
  });
});
