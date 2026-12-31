/*
 * Copyright 2026 Commonwealth Scientific and Industrial Research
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

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { populateQuestionnaire } from '@aehrc/sdc-populate';
import { inAppExtract } from '@aehrc/sdc-template-extract';
import Playground from '../components/Playground';

const mockEnqueueSnackbar = jest.fn();

jest.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: mockEnqueueSnackbar })
}));
jest.mock('@aehrc/sdc-populate', () => ({ populateQuestionnaire: jest.fn() }));
jest.mock('@aehrc/sdc-template-extract', () => ({
  inAppExtract: jest.fn(),
  extractResultIsOperationOutcome: jest.fn(() => false)
}));
jest.mock('@aehrc/smart-forms-renderer', () => {
  const store = { use: new Proxy({}, { get: () => () => jest.fn() }) };
  return {
    useQuestionnaireStore: store,
    useQuestionnaireResponseStore: { use: { updatableResponse: () => ({}) } },
    useSmartConfigStore: store,
    removeEmptyAnswersFromResponse: jest.fn(),
    destroyForm: jest.fn(),
    buildForm: jest.fn()
  };
});
jest.mock('../stores/extractDebuggerStore', () => ({
  useExtractDebuggerStore: { use: new Proxy({}, { get: () => () => jest.fn() }) }
}));
jest.mock('../../../utils/manageForm', () => ({ resetAndBuildForm: jest.fn() }));
jest.mock('../../prepopulate/utils/callback', () => ({ fetchResourceCallback: jest.fn() }));
jest.mock('../../configChecker/contexts/ConfigContext', () => ({
  ConfigContext: jest.requireActual('react').createContext({ config: {} })
}));

// Child components: only the two that drive the extraction are needed
jest.mock('../components/PlaygroundPicker', () => ({
  __esModule: true,
  default: (props: { onBuildQuestionnaireFromResource: (q: object) => void }) => (
    <button onClick={() => props.onBuildQuestionnaireFromResource({})}>Build</button>
  )
}));
jest.mock('../components/PlaygroundRenderer', () => ({
  __esModule: true,
  default: (props: {
    isExtracting: boolean;
    onTemplateExtract: (modifiedOnly: boolean) => void;
  }) => (
    <button disabled={props.isExtracting} onClick={() => props.onTemplateExtract(true)}>
      Extract modified only
    </button>
  )
}));
jest.mock('../components/PlaygroundHeader', () => () => null);
jest.mock('../components/JsonEditor', () => () => null);
jest.mock('../../../components/Snackbar/CloseSnackbar', () => () => null);
jest.mock('../../../components/Spinners/PopulationProgressSpinner', () => () => null);
jest.mock('react-dnd', () => ({
  DndProvider: ({ children }: { children: React.ReactNode }) => children
}));
jest.mock('react-dnd-html5-backend', () => ({ HTML5Backend: {} }));
jest.mock('allotment', () => ({
  Allotment: ({ children }: { children: React.ReactNode }) => children
}));
jest.mock('allotment/dist/style.css', () => ({}), { virtual: true });

async function extractModifiedOnly(populateOutput: object) {
  (populateQuestionnaire as jest.Mock).mockResolvedValue(populateOutput);
  (inAppExtract as jest.Mock).mockResolvedValue({ extractResult: { extractedBundle: {} } });

  render(<Playground />);
  fireEvent.click(screen.getByText('Build'));
  fireEvent.click(await screen.findByText('Extract modified only'));
}

describe('Playground template-based extraction (modified only)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.setItem(
      'playgroundLaunchPatient',
      JSON.stringify({ resourceType: 'Patient', id: 'pat-1' })
    );
  });

  it('does not extract when there is no populated response to compare against', async () => {
    await extractModifiedOnly({ populateSuccess: false, populateResult: null });

    await waitFor(() =>
      expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
        expect.stringContaining('population failed'),
        expect.objectContaining({ variant: 'error' })
      )
    );
    expect(inAppExtract).not.toHaveBeenCalled();
    expect(screen.getByText('Extract modified only')).not.toBeDisabled();
  });

  it('compares against the populated response', async () => {
    const populatedResponse = { resourceType: 'QuestionnaireResponse' };
    await extractModifiedOnly({ populateSuccess: true, populateResult: { populatedResponse } });

    await waitFor(() => expect(inAppExtract).toHaveBeenCalledTimes(1));
    expect((inAppExtract as jest.Mock).mock.calls[0][2]).toBe(populatedResponse);
  });
});
