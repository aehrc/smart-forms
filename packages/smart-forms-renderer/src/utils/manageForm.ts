import type {
  Questionnaire,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer
} from 'fhir/r4';
import type { RendererConfig } from '../stores';
import {
  questionnaireResponseStore,
  questionnaireStore,
  rendererConfigStore,
  smartConfigStore,
  terminologyServerStore
} from '../stores';
import { initialiseQuestionnaireResponse } from './initialise';
import { removeEmptyAnswersFromItemRecursive } from './removeEmptyAnswers';
import { readEncounter, readPatient, readUser } from '../api/smartClient';
import type Client from 'fhirclient/lib/Client';
import { updateQuestionnaireResponse } from './genericRecursive';
import { removeInternalRepeatIdsRecursive } from './removeRepeatId';
import type { ComponentType } from 'react';
import type { QItemOverrideComponentProps, SdcUiOverrideComponentProps } from '../interfaces';
import { formUpdateQueueStore } from '../stores/formUpdateQueueStore';

/**
 * Parameters for `buildForm()`.
 */
export interface BuildFormParams {
  /**
   * The Questionnaire resource to be rendered.
   */
  questionnaire: Questionnaire;

  /**
   * An optional pre-populated, draft, or loaded QuestionnaireResponse to initialise the form with.
   * If not provided, an empty QuestionnaireResponse will be created.
   */
  questionnaireResponse?: QuestionnaireResponse;

  /**
   * Whether to apply read-only mode to all items in the form view.
   */
  readOnly?: boolean;

  /**
   * A terminology server URL to fetch terminology data.
   * If available, preferredTerminologyServer SDC extension still takes precedence over this.
   * If not provided, a fallback public Ontoserver terminology server will be used.
   */
  terminologyServerUrl?: string;

  /**
   * Additional key-value pairs of SDC variables and values to feed into the renderer's FhirPathContext.
   * Likely used for passing in data from a pre-population module.
   * Example: `{ 'ObsBodyHeight': <Bundle of height observations> }`.
   */
  additionalContext?: Record<string, any>;

  /**
   * Whether to preserve the current navigation state (e.g. current page in paged forms, current tab in tabbed forms) when rebuilding the form.
   * This is useful when you want to perform re-population or other updates without losing the user's current position in the form.
   */
  preserveNavigationState?: boolean;

  /**
   * Optional renderer styling and behavioural configurations to have fine-grained control over the styling and behaviour of the renderer.
   */
  rendererConfigOptions?: RendererConfig;

  /**
   * Key-value pairs of React component overrides for specific Questionnaire Items via linkId.
   * Example: `{ 'linkId123': MyCustomComponent }`
   */
  qItemOverrideComponents?: Record<string, ComponentType<QItemOverrideComponentProps>>;

  /**
   * Key-value pairs of React component overrides for SDC UI Controls, as defined in:
   * https://hl7.org/fhir/extensions/ValueSet-questionnaire-item-control.html
   * Example: `{ 'example-code': MyCustomUIComponent }`
   */
  sdcUiOverrideComponents?: Record<string, ComponentType<SdcUiOverrideComponentProps>>;
}

// Aborted when a newer buildForm() call starts, so that only the most recent call writes to the stores
let latestBuildController: AbortController | null = null;

// The most recent buildForm() call: its promise, and its signal, aborted when a newer call replaces it
let latestBuild: { promise: Promise<boolean>; signal: AbortSignal } | null = null;

// True from when a buildForm() call starts writing to the stores until a call completes or fails
let isBuildInProgress = false;

// The questionnaire store's itemMap when the first of a run of overlapping calls started,
// kept across replacements so that a failing call can tell whether any of them published a questionnaire
let itemMapBeforeBuild: Record<string, unknown> | null = null;

/**
 * Build the form with an initial Questionnaire and an optional filled QuestionnaireResponse.
 * If a QuestionnaireResponse is not provided, an empty QuestionnaireResponse is set as the initial QuestionnaireResponse.
 *
 * The build process also supports:
 * - Applying readOnly mode to all items in the form view
 * - Providing a default terminology server URL (fallbacks to a public Ontoserver instance if not provided)
 * - Passing additional SDC variables into the FhirPathContext (e.g. for pre-population purposes)
 * - Adjusting renderer styling and behaviour via `rendererConfigStore`
 * - Overriding QuestionnaireItem rendering via `qItemOverrideComponents`
 * - Overriding SDC UI controls via `sdcUiOverrideComponents`
 *
 * The most recent call wins. If `buildForm()` is called again before an earlier call finishes,
 * the earlier call stops writing to the stores and resolves to `false` without building its form.
 * Form updates queued or in progress when `buildForm()` is called, or made on the previous form while it builds, are discarded.
 * The new form starts with an empty change history.
 * If this call fails after it published its questionnaire but before its response, or while an earlier call
 * it replaced was unfinished and any of the overlapping calls had published its questionnaire,
 * the form is destroyed rather than left half-built.
 * Otherwise, the form in the stores is kept: the last built form with its unsaved answers,
 * or this call's form if only its first expression run failed.
 * Keeping the form does not roll back the renderer config or the terminology server URL that the failed call already set.
 *
 * @param params - {@link BuildFormParams} containing the configuration for building the form
 * @returns `true` if the form was built, `false` if a newer `buildForm()` call replaced this one
 *
 * @author Sean Fong
 */
export function buildForm(params: BuildFormParams): Promise<boolean> {
  latestBuildController?.abort();
  const buildController = new AbortController();
  latestBuildController = buildController;
  const signal = buildController.signal;

  const promise = buildFormUntilReplaced(params, signal);

  // A store subscriber may have started a newer call while this one was writing: that call is the latest
  if (!signal.aborted) {
    latestBuild = { promise, signal };
  }
  return promise;
}

/**
 * Resolves once the most recent `buildForm()` call has settled, following any newer calls made meanwhile.
 * Used by the hooks, whose own build can be replaced by a `buildForm()` call made elsewhere.
 */
export async function waitForLatestBuild(): Promise<void> {
  let build = latestBuild;
  while (build) {
    // Stop waiting for a build as soon as a newer call replaces it
    const { promise, signal } = build;
    await Promise.race([
      promise.catch(() => {}),
      new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
        }
        signal.addEventListener('abort', () => resolve(), { once: true });
      })
    ]);
    if (build === latestBuild) {
      return;
    }
    build = latestBuild;
  }
}

async function buildFormUntilReplaced(
  params: BuildFormParams,
  signal: AbortSignal
): Promise<boolean> {
  const {
    questionnaire,
    questionnaireResponse,
    readOnly = false,
    terminologyServerUrl,
    additionalContext,
    rendererConfigOptions,
    qItemOverrideComponents,
    sdcUiOverrideComponents
  } = params;

  const replacesUnfinishedBuild = isBuildInProgress;
  isBuildInProgress = true;
  // The store's state is replaced before subscribers are notified, so a new itemMap shows a questionnaire was published.
  // A call that replaces an unfinished one keeps the itemMap recorded when the first overlapping call started
  if (!replacesUnfinishedBuild) {
    itemMapBeforeBuild = questionnaireStore.getState().itemMap;
  }
  let isResponseBuilt = false;

  try {
    // A store subscriber may start a newer buildForm() call during any store write,
    // so the signal is checked after each one

    // Updates queued or in progress belong to the previous form
    formUpdateQueueStore.getState().resetQueue();
    if (signal.aborted) {
      return false;
    }

    // Destroy previous questionnaire and questionnaireResponse state before building a new one
    if (rendererConfigOptions) {
      rendererConfigStore.getState().setRendererConfig(rendererConfigOptions);
      if (signal.aborted) {
        return false;
      }
    }

    // Reset terminology server
    if (terminologyServerUrl) {
      terminologyServerStore.getState().setUrl(terminologyServerUrl);
    } else {
      terminologyServerStore.getState().resetUrl();
    }
    if (signal.aborted) {
      return false;
    }

    // QR is set to undefined here to prevent it from being initialised twice. This is defined like that for backward compatibility purposes.
    // Warning: setting the QR here breaks pre-pop. For initialisation logic, do it in questionnaireStore.getState().updateExpressions() with isInitialUpdate=true.
    await questionnaireStore
      .getState()
      .buildSourceQuestionnaire(
        questionnaire,
        undefined,
        additionalContext,
        terminologyServerUrl,
        readOnly,
        qItemOverrideComponents,
        sdcUiOverrideComponents,
        signal
      );
    if (signal.aborted) {
      return false;
    }

    // Updates made on the previous form while this build was waiting would overwrite the new form
    formUpdateQueueStore.getState().resetQueue();
    if (signal.aborted) {
      return false;
    }

    // Initialise an empty questionnaireResponse from a given questionnaire
    // Optionally takes in an existing questionnaireResponse to be initialised
    const initialisedQuestionnaireResponse = initialiseQuestionnaireResponse(
      questionnaire,
      questionnaireResponse
    );

    // Set initialised QuestionnaireResponse as the source response in the store
    questionnaireResponseStore.getState().buildSourceResponse(initialisedQuestionnaireResponse);
    if (signal.aborted) {
      return false;
    }
    isResponseBuilt = true;

    // Process expressions asynchronously, continuing with the store's updatable response rather than
    // the initialised one - the store gives it repeat instance ids, which the update must keep
    await questionnaireStore
      .getState()
      .updateExpressions(questionnaireResponseStore.getState().updatableResponse, true, signal);
    if (signal.aborted) {
      return false;
    }

    // Reset tabs and pages to the first tab/page if needed
    // If anyone requests for an option to preserve navigation state in the future, we can add a parameter for it
    const { currentTabIndex, currentPageIndex } = questionnaireStore.getState();
    if (currentTabIndex !== 0) {
      questionnaireStore.getState().resetToFirstVisibleTab();
      if (signal.aborted) {
        return false;
      }
    }
    if (currentPageIndex !== 0) {
      questionnaireStore.getState().resetToFirstVisiblePage();
      if (signal.aborted) {
        return false;
      }
    }

    isBuildInProgress = false;
    return true;
  } catch (error) {
    // Once a newer call has started, a failure in this call's remaining work is ignored: the call resolves to false
    if (signal.aborted) {
      return false;
    }
    isBuildInProgress = false;

    // If no overlapping call published a questionnaire, the stores still hold the last built form: keep it.
    // Otherwise destroy a form that the call this one replaced left unfinished,
    // or this call's questionnaire if it was published without its response
    const isQuestionnairePublished = questionnaireStore.getState().itemMap !== itemMapBeforeBuild;
    if (isQuestionnairePublished && (replacesUnfinishedBuild || !isResponseBuilt)) {
      formUpdateQueueStore.getState().resetQueue();
      destroyForm();
      // A store subscriber may have started a newer call during the cleanup
      if (signal.aborted) {
        return false;
      }
    }
    throw error;
  }
}

/**
 * Parameters for `repopulateForm()`.
 */
export interface RepopulateFormParams {
  /**
   * The re-populated QuestionnaireResponse to set as the new source response.
   */
  questionnaireResponse: QuestionnaireResponse;

  /**
   * Optional additional key-value pairs of SDC variables and values to feed into the renderer's FhirPathContext.
   * Useful for pre-population or enriching the context used by calculatedExpressions.
   * Example: `{ 'ObsBloodPressure': <Bundle of BP observations> }`
   */
  additionalContext?: Record<string, any>;
}

/**
 * Re-populate the form with a provided (already filled) QuestionnaireResponse.
 *
 * This function does not modify the Questionnaire state.
 * It replaces the current QuestionnaireResponse state in the store and triggers a form update so that SDC expressions are re-evaluated against the new response.
 *
 * @param params - {@link RepopulateFormParams} containing the configuration for repopulating the form
 *
 * @author Sean Fong
 */
export function repopulateForm(params: RepopulateFormParams): void {
  const { questionnaireResponse, additionalContext } = params;

  // Update additionalContext if provided
  if (additionalContext) {
    questionnaireStore.getState().setAdditionalContext(additionalContext);
  }

  // Set re-populated QuestionnaireResponse as the source response in the store
  questionnaireResponseStore.getState().buildSourceResponse(questionnaireResponse);

  // Enqueue an initial form update to process expressions, using the store's updatable response
  // rather than the given one - the store gives it repeat instance ids, which the update must keep
  formUpdateQueueStore.getState().enqueueFormUpdate({
    questionnaireResponse: questionnaireResponseStore.getState().updatableResponse
  });
}

/**
 * Destroy the form to clean up the questionnaire and questionnaireResponse stores.
 *
 * @author Sean Fong
 */
export function destroyForm(): void {
  questionnaireStore.getState().destroySourceQuestionnaire();
  questionnaireResponseStore.getState().destroySourceResponse();
}

/**
 * Initialise the FHIRClient object to make further FHIR calls in the renderer.
 * Note that this does not provide pre-population capabilities.
 *
 * @param fhirClient - FHIRClient object to perform further FHIR calls. At the moment it's only used in answerExpressions
 *
 * @author Sean Fong
 */
export async function initialiseFhirClient(fhirClient: Client): Promise<void> {
  smartConfigStore.getState().setClient(fhirClient);
  const patientPromise = readPatient(fhirClient);
  const userPromise = readUser(fhirClient);
  const encounterPromise = readEncounter(fhirClient);

  const [patient, user, encounter] = await Promise.all([
    patientPromise,
    userPromise,
    encounterPromise
  ]);
  smartConfigStore.getState().setPatient(patient);
  smartConfigStore.getState().setUser(user);
  smartConfigStore.getState().setEncounter(encounter);
}

/**
 * Get the filled QuestionnaireResponse at its current state.
 * If no changes have been made to the form, the initial QuestionnaireResponse is returned.
 *
 * @author Sean Fong
 */
export function getResponse(): QuestionnaireResponse {
  const cleanResponse = removeInternalIdsFromResponse(
    questionnaireStore.getState().sourceQuestionnaire,
    questionnaireResponseStore.getState().updatableResponse
  );
  return structuredClone(cleanResponse);
}

/**
 * Remove all empty/hidden answers from the filled QuestionnaireResponse.
 * This takes into account enableWhens, enableWhenExpressions, items without item.answer, empty item.answer arrays and empty strings.
 * This does not remove items that are hidden by the http://hl7.org/fhir/StructureDefinition/questionnaire-hidden extension.
 *
 * @author Sean Fong
 */
export function removeEmptyAnswersFromResponse(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse
): QuestionnaireResponse {
  const enableWhenIsActivated = questionnaireStore.getState().enableWhenIsActivated;
  const enableWhenItems = questionnaireStore.getState().enableWhenItems;
  const enableWhenExpressions = questionnaireStore.getState().enableWhenExpressions;

  return updateQuestionnaireResponse(
    questionnaire,
    questionnaireResponse,
    removeEmptyAnswersFromItemRecursive,
    {
      enableWhenIsActivated,
      enableWhenItems,
      enableWhenExpressions
    }
  );
}

/**
 * Remove all instances of item.answer.id from the filled QuestionnaireResponse.
 * These IDs are used internally for rendering repeating items, and can be safely left out of the final response.
 *
 * @author Sean Fong
 */
export function removeInternalIdsFromResponse(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse
): QuestionnaireResponse {
  const questionnaireResponseToUpdate = structuredClone(questionnaireResponse);

  return updateQuestionnaireResponse(
    questionnaire,
    questionnaireResponseToUpdate,
    removeInternalRepeatIdsRecursive,
    undefined
  );
}

const answerValueKeys: (keyof QuestionnaireResponseItemAnswer)[] = [
  'valueBoolean',
  'valueDecimal',
  'valueInteger',
  'valueDate',
  'valueDateTime',
  'valueTime',
  'valueString',
  'valueUri',
  'valueAttachment',
  'valueCoding',
  'valueQuantity',
  'valueReference'
];

/**
 * Check if a QuestionnaireResponseItemAnswer has an actual value - any value[x] property or nested items.
 * Returns false for stub answers that only carry an internal answer key e.g. { id: answerKey }, which
 * components emit via createEmptyQrItem() when a field is cleared.
 */
export function answerHasValue(answer: QuestionnaireResponseItemAnswer): boolean {
  return (
    answerValueKeys.some((key) => answer[key] !== undefined) ||
    (!!answer.item && answer.item.length > 0)
  );
}

/**
 * Check if a QuestionnaireResponseItem has either an item or an answer property.
 * Answers only count if at least one entry has an actual value - a lone stub answer
 * { id: answerKey } left behind by clearing a field does not count.
 *
 * @author Sean Fong
 */
export function qrItemHasItemsOrAnswer(qrItem: QuestionnaireResponseItem): boolean {
  if (!!qrItem.item && qrItem.item.length > 0) {
    return true;
  }

  return !!qrItem.answer && qrItem.answer.length > 0 && qrItem.answer.some(answerHasValue);
}
