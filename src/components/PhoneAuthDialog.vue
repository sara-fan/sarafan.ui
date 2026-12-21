<script setup>
// Copyright (C) 2026 Maxim [maxirmx] Samsonov (www.sw.consulting)
// All rights reserved.
// This file is a part of the Sarafan application

import { useValidationFocus, validationFields } from '../validationFocus.js'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import { BRAND_ICON_URL } from '../branding.js'
import { nextChangeDelay, scheduleBoundary } from '../consentTiming.js'
import {
  CORE_PROBLEM_TYPES,
  asServiceUnavailableProblem,
  createInternalProblem,
  isServiceUnavailableProblem,
  normalizeProblem,
  presentProblem,
  problemFieldErrors
} from '../errors/problem.js'
import { useAuthenticationReturn } from '../stores/authenticationReturn.js'
import { useConsents } from '../stores/consents.js'
import { useSession } from '../stores/session.js'
import UiAlert from './ui/UiAlert.vue'
import UiButton from './ui/UiButton.vue'
import UiDialog from './ui/UiDialog.vue'
import UiField from './ui/UiField.vue'
import UiSelectionControl from './ui/UiSelectionControl.vue'

const props = defineProps({
  modelValue: { type: Boolean, default: true },
  returnContext: { type: String, default: 'global' }
})
const emit = defineEmits(['update:modelValue', 'authenticated'])
const session = useSession()
const route = useRoute()
const router = useRouter()
const authenticationReturn = useAuthenticationReturn()
let resumedRequirements = null
const consentStore = useConsents()
const step = ref('phone')
const phone = ref('')
const code = ref('')
const resolution = ref(null)
const termsDocument = ref(null)
const pdDocument = ref(null)
const documentDeadline = ref(Infinity)
const onboardingToken = ref('')
const termsAccepted = ref(false)
const personalDataAccepted = ref(false)
const busy = ref(false)
const problem = ref(null)
const focusRoot = ref(null)
const codeField = ref(null)
let consentRetryFingerprint = ''
let consentRetryKey = ''
let operationGeneration = 0
let hasOpened = props.modelValue
let resolveAbortController = null
let codeRequestAbortController = null
let verifyAbortController = null

const agreementKind = computed(() => consentStore.kindByAlias('user-agreement'))
const personalDataKind = computed(() => consentStore.kindByAlias('personal-data-consent'))
const requiresAgreement = computed(() => Number.isInteger(agreementKind.value)
  && resolution.value?.requiredDocumentKinds.includes(agreementKind.value))
const requiresPersonalData = computed(() => Number.isInteger(personalDataKind.value)
  && resolution.value?.requiredDocumentKinds.includes(personalDataKind.value))
const requirementsReady = computed(() => (!requiresAgreement.value || termsAccepted.value)
  && (!requiresPersonalData.value || personalDataAccepted.value))
const isRegistration = computed(() => resolution.value?.nextStep === session.flowValue('registration'))
const dialogTitle = computed(() => ({
  phone: 'Вход или регистрация',
  requirements: isRegistration.value ? 'Регистрация' : 'Подтверждение документов',
  code: 'Введите код'
})[step.value])
const error = computed(() => problem.value ? presentProblem(problem.value) : session.notice.value)
const phoneErrors = computed(() => problemFieldErrors(problem.value, 'phone'))
const errorTitle = computed(() => problem.value && !isServiceUnavailableProblem(problem.value)
  ? problem.value.title : '')
const codeErrors = computed(() => problemFieldErrors(problem.value, 'code'))
const termsErrors = computed(() => problemFieldErrors(problem.value, 'termsAccepted'))
const personalDataErrors = computed(() => [...new Set(Object.keys(problem.value?.errors ?? {})
  .filter(field => /^personalDataConsent(?:\.|$)/iu.test(field))
  .flatMap(field => problemFieldErrors(problem.value, field)))])
const termsDescribedBy = computed(() => termsErrors.value.length ? 'authentication-terms-error' : undefined)
const personalDataDescribedBy = computed(() => personalDataErrors.value.length ? 'authentication-personal-error' : undefined)

function resetAfterPhone() {
  documentDeadline.value = Infinity
  step.value = 'phone'
  code.value = ''
  resolution.value = null
  termsDocument.value = null
  pdDocument.value = null
  onboardingToken.value = ''
  termsAccepted.value = false
  personalDataAccepted.value = false
  problem.value = null
  consentRetryFingerprint = ''
  consentRetryKey = ''
}

function cancelVerification() {
  verifyAbortController?.abort()
  verifyAbortController = null
}

function cancelCodeRequest() {
  codeRequestAbortController?.abort()
  codeRequestAbortController = null
}

function cancelResolution() {
  resolveAbortController?.abort()
  resolveAbortController = null
}

function invalidateOperation() {
  operationGeneration++
  cancelResolution()
  cancelCodeRequest()
  cancelVerification()
  return operationGeneration
}

onBeforeUnmount(invalidateOperation)

function restoreRequirements(value) {
  phone.value = value.phone
  resolution.value = value.resolution
  termsDocument.value = value.termsDocument
  pdDocument.value = value.pdDocument
  documentDeadline.value = value.documentDeadline
  termsAccepted.value = value.termsAccepted
  personalDataAccepted.value = value.personalDataAccepted
  problem.value = value.problem
  consentRetryFingerprint = value.consentRetryFingerprint
  consentRetryKey = value.consentRetryKey
  step.value = 'requirements'
}

function documentRoute(document) {
  const target = { name:'legal-document', params:{ documentRef:document.id } }
  if (router.resolve(target).fullPath === route.fullPath) target.hash = '#document-content'
  return target
}

function checkDocumentLink(event) {
  if (globalThis.performance.now() < documentDeadline.value) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (!busy.value) refreshDocuments()
}

function openLegalDocument(event, document) {
  if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const documentPath = router.resolve(documentRoute(document)).fullPath
  authenticationReturn.save({
    owner:props.returnContext,
    originPath:route.fullPath,
    documentPath,
    customerId:session.customer.value?.id ?? null,
    label:isRegistration.value ? 'Вернуться к регистрации' : 'Вернуться ко входу',
    state:{
      phone:phone.value, resolution:resolution.value,
      termsDocument:termsDocument.value, pdDocument:pdDocument.value,
      documentDeadline:documentDeadline.value,
      termsAccepted:termsAccepted.value, personalDataAccepted:personalDataAccepted.value,
      problem:problem.value, consentRetryFingerprint, consentRetryKey
    }
  })
  emit('update:modelValue', false)
}

watch([() => route.fullPath, authenticationReturn.resumeGeneration], ([path]) => {
  authenticationReturn.observeRoute(path)
  const saved = authenticationReturn.take(props.returnContext, path, session.customer.value?.id ?? null)
  if (!saved) return
  resumedRequirements = saved
  if (props.modelValue) {
    restoreRequirements(saved)
    resumedRequirements = null
  } else emit('update:modelValue', true)
}, { immediate:true })

watch(() => session.customer.value?.id, () => authenticationReturn.clear())

watch(() => props.modelValue, open => {
  invalidateOperation()
  busy.value = false
  if (open) {
    if (hasOpened) session.clearNotice()
    hasOpened = true
    phone.value = ''
    resetAfterPhone()
    if (resumedRequirements) {
      restoreRequirements(resumedRequirements)
      resumedRequirements = null
    } else authenticationReturn.clear()
  }
})

watch([step, busy, () => props.modelValue], async ([currentStep, isBusy, open]) => {
  if (!open || isBusy || currentStep !== 'code') return
  await nextTick()
  if (props.modelValue && !busy.value && step.value === 'code') {
    codeField.value?.$el?.querySelector('input')?.focus()
  }
}, { flush:'post' })

const currentOperation = operation => props.modelValue && operation === operationGeneration

watch([documentDeadline, step, busy, () => props.modelValue], ([deadline, phase, pending, open], _, onCleanup) => {
  if (!open || pending || phase !== 'requirements' || !Number.isFinite(deadline)) return
  let timer
  function checkDeadline() {
    const remaining = deadline - globalThis.performance.now()
    if (remaining > 0) scheduleBoundary(Math.ceil(remaining), id => { timer = id }, checkDeadline)
    else refreshDocuments()
  }
  checkDeadline()
  onCleanup(() => globalThis.clearTimeout(timer))
}, { immediate:true })

async function refreshDocuments() {
  const operation = invalidateOperation()
  resetAfterPhone()
  busy.value = true
  try {
    await resolveCurrentPhone(operation, { allowCodeRequest:false })
  } catch (value) {
    if (currentOperation(operation)) problem.value = normalizeAuthenticationProblem(value)
  } finally {
    if (currentOperation(operation)) busy.value = false
  }
}

async function requestCodeForOperation(resolvedPhone, consents, operation) {
  cancelCodeRequest()
  const controller = new globalThis.AbortController()
  codeRequestAbortController = controller
  try {
    return await session.requestCode(
      resolvedPhone,
      consents,
      () => currentOperation(operation),
      controller.signal
    )
  } finally {
    if (codeRequestAbortController === controller) codeRequestAbortController = null
  }
}

async function loadRequiredDocuments(value, operation) {
  await consentStore.ensureOps()
  if (!currentOperation(operation)) return false
  const required = value.requiredDocumentKinds
  const agreement = agreementKind.value
  const personalData = personalDataKind.value
  if (required.some(kind => !consentStore.kindName(kind))) throw createInternalProblem('protocolError')
  if (value.nextStep === session.flowValue('agreement')
      && (!required.length || required.some(kind => kind !== agreement && kind !== personalData))
    || value.nextStep === session.flowValue('registration')
      && (!required.includes(personalData)
        || required.some(kind => kind !== agreement && kind !== personalData))) {
    throw createInternalProblem('protocolError')
  }
  const started = globalThis.performance.now()
  const requests = required.map(kind => consentStore.current(kind))
  const results = await Promise.all(requests)
  if (!currentOperation(operation)) return false
  const byKind = new Map(results.map(result => [result.document?.kind, result.document]))
  const needsAgreement = required.includes(agreement)
  const needsPersonalData = required.includes(personalData)
  termsDocument.value = needsAgreement ? byKind.get(agreement) || null : null
  pdDocument.value = needsPersonalData ? byKind.get(personalData) || null : null
  if ((needsAgreement && !termsDocument.value) || (needsPersonalData && !pdDocument.value)) {
    throw createInternalProblem('invalidInput', { detail: 'Нет действующих документов для продолжения.' })
  }
  documentDeadline.value = started + Math.min(...results.map(result => nextChangeDelay(result) ?? Infinity))
  return true
}

function validateResolution(value) {
  const codeStep = session.flowValue('code')
  const agreementStep = session.flowValue('agreement')
  const registrationStep = session.flowValue('registration')
  if (value.nextStep === codeStep && value.requiredDocumentKinds.length === 0) return
  if (value.nextStep === agreementStep && value.requiredDocumentKinds.length >= 1) return
  if (value.nextStep === registrationStep && value.requiredDocumentKinds.length >= 1) return
  throw createInternalProblem('protocolError')
}

async function continueResolution(value, resolvedPhone, operation, allowCodeRequest) {
  validateResolution(value)
  // A scheduled refresh must never send an SMS without a user action.
  if (!allowCodeRequest && value.nextStep === session.flowValue('code')) return
  resolution.value = value
  if (value.nextStep === session.flowValue('code')) {
    const receipt = await requestCodeForOperation(resolvedPhone, {}, operation)
    if (!currentOperation(operation) || !receipt) return
    if (receipt.onboardingToken !== null) throw createInternalProblem('protocolError')
    step.value = 'code'
    return
  }
  if (await loadRequiredDocuments(value, operation) && currentOperation(operation)) step.value = 'requirements'
}

async function resolveCurrentPhone(operation, { allowCodeRequest = true } = {}) {
  const resolvedPhone = phone.value
  problem.value = null
  resolution.value = null
  termsDocument.value = null
  pdDocument.value = null
  termsAccepted.value = false
  personalDataAccepted.value = false
  onboardingToken.value = ''
  consentRetryFingerprint = ''
  consentRetryKey = ''
  cancelResolution()
  const controller = new globalThis.AbortController()
  resolveAbortController = controller
  let value
  try {
    value = await session.resolvePhone(resolvedPhone, () => currentOperation(operation), controller.signal)
  } finally {
    if (resolveAbortController === controller) resolveAbortController = null
  }
  if (!currentOperation(operation) || !value) return
  await continueResolution(value, resolvedPhone, operation, allowCodeRequest)
}

function consentPayload() {
  const payload = {}
  if (requiresAgreement.value) {
    payload.termsAccepted = true
    payload.termsDocumentId = termsDocument.value.id
  }
  if (requiresPersonalData.value) {
    const fingerprint = JSON.stringify([phone.value, pdDocument.value.id, pdDocument.value.contentHash])
    if (fingerprint !== consentRetryFingerprint) {
      consentRetryFingerprint = fingerprint
      consentRetryKey = globalThis.crypto.randomUUID()
    }
    payload.personalDataConsent = {
      documentId: pdDocument.value.id,
      contentHash: pdDocument.value.contentHash,
      decision: 'grant',
      idempotencyKey: consentRetryKey
    }
  }
  return payload
}

function needsRestart(value) {
  return [
    CORE_PROBLEM_TYPES.consentVersionChanged,
    CORE_PROBLEM_TYPES.invalidAuthRequest,
    CORE_PROBLEM_TYPES.onboardingConsentExpired,
    CORE_PROBLEM_TYPES.authenticationRequirementsChanged
  ].includes(value?.type)
}

function normalizeAuthenticationProblem(value) {
  const normalized = normalizeProblem(value)
  return isServiceUnavailableProblem(normalized) ? asServiceUnavailableProblem(normalized) : normalized
}

async function restartFlow(value, operation) {
  resetAfterPhone()
  busy.value = true
  problem.value = normalizeAuthenticationProblem(value)
  try {
    await resolveCurrentPhone(operation)
  } catch (restartProblem) {
    if (currentOperation(operation)) problem.value = normalizeAuthenticationProblem(restartProblem)
  }
}

async function submitPhoneAction() {
  const normalizedPhone = phone.value.trim()
  if (!normalizedPhone) {
    problem.value = createInternalProblem('invalidInput', {
      detail: 'Введите номер телефона.',
      errors: { phone: ['Введите номер телефона.'] }
    })
    return
  }
  phone.value = normalizedPhone
  const operation = invalidateOperation()
  busy.value = true
  problem.value = null
  try {
    await resolveCurrentPhone(operation)
  } catch (value) {
    if (!currentOperation(operation)) return
    if (needsRestart(value)) await restartFlow(value, operation)
    else problem.value = normalizeAuthenticationProblem(value)
  } finally {
    if (currentOperation(operation)) busy.value = false
  }
}

async function submitRequirementsAction() {
  if (globalThis.performance.now() >= documentDeadline.value) return refreshDocuments()
  if (!requirementsReady.value) return

  const operation = invalidateOperation()
  busy.value = true
  problem.value = null
  try {
    const receipt = await requestCodeForOperation(phone.value, consentPayload(), operation)
    if (!currentOperation(operation) || !receipt) return
    // Core requires receipts for both agreement and registration; only the Code flow permits null.
    if (typeof receipt.onboardingToken !== 'string') throw createInternalProblem('protocolError')
    onboardingToken.value = receipt.onboardingToken
    step.value = 'code'
  } catch (value) {
    if (!currentOperation(operation)) return
    if (needsRestart(value)) await restartFlow(value, operation)
    else problem.value = normalizeAuthenticationProblem(value)
  } finally {
    if (currentOperation(operation)) busy.value = false
  }
}

async function submitCodeAction() {
  const normalizedCode = code.value.trim()
  if (!normalizedCode) {
    problem.value = createInternalProblem('invalidInput', {
      detail: 'Введите код подтверждения',
      errors: { code: ['Введите код подтверждения'] }
    })
    return
  }
  const operation = invalidateOperation()
  const controller = new globalThis.AbortController()
  verifyAbortController = controller
  busy.value = true
  problem.value = null
  try {
    const verifiedCustomer = await session.verifyCode(
      {
        phone: phone.value,
        code: normalizedCode,
        ...(onboardingToken.value ? { onboardingToken:onboardingToken.value } : {})
      },
      () => currentOperation(operation),
      controller.signal
    )
    if (!verifiedCustomer) return
    emit('authenticated', verifiedCustomer)
    emit('update:modelValue', false)
  } catch (value) {
    if (!currentOperation(operation)) return
    if (needsRestart(value)) {
      await restartFlow(value, operation)
    } else {
      problem.value = normalizeAuthenticationProblem(value)
      if (problem.value.type === CORE_PROBLEM_TYPES.invalidCode) {
        code.value = ''
      }
    }
  } finally {
    if (verifyAbortController === controller) verifyAbortController = null
    if (currentOperation(operation)) busy.value = false
  }
}
function submitPhone(...args) { return focusAfter(() => submitPhoneAction(...args), () => validationFields(problem.value, authenticationFocusOptions)) }

function submitRequirements(...args) { return focusAfter(() => submitRequirementsAction(...args), () => validationFields(problem.value, authenticationFocusOptions)) }

function submitCode(...args) { return focusAfter(() => submitCodeAction(...args), () => validationFields(problem.value, authenticationFocusOptions)) }

const authenticationFocusOptions = {
  types:{
    'https://sarafan.sw.consulting/problems/invalid-phone':['phone'],
    'https://sarafan.sw.consulting/problems/invalid-code':['code']
  },
  aliases:{ personalDataConsent:'personalDataConsent' }
}
const focusAfter = useValidationFocus(focusRoot, {
  context:() => [props.modelValue, session.customer.value?.id, route.fullPath],
  active:() => props.modelValue,
  ready:() => !busy.value
})
</script>

<template>
  <UiDialog
    :model-value="modelValue"
    :title="dialogTitle"
    title-id="phone-auth-title"
    max-width="480"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <img
        class="auth-dialog__brand"
        :src="BRAND_ICON_URL"
        alt=""
        aria-hidden="true"
      >
    </template>

    <form
      v-if="step === 'phone'"
      ref="focusRoot"
      class="auth-form"
      @submit.prevent="submitPhone"
    >
      <p>Укажите телефон. Если аккаунт ещё не создан или отключён, мы предложим регистрацию.</p>
      <UiField
        v-model="phone"
        name="phone"
        label="Номер телефона"
        placeholder="+7 999 123-45-67"
        autocomplete="tel"
        inputmode="tel"
        :disabled="busy"
        :errors="phoneErrors"
      />
      <UiAlert
        v-if="error"
        class="form-error"
        :title="errorTitle"
      >
        {{ error }}
      </UiAlert>
      <UiButton
        type="submit"
        variant="primary"
        block
        :loading="busy"
      >
        Продолжить
      </UiButton>
    </form>

    <form
      v-else-if="step === 'requirements'"
      ref="focusRoot"
      class="auth-form"
      @submit.prevent="submitRequirements"
    >
      <div class="consent-registration">
        <div
          v-if="requiresAgreement"
          class="consent-registration__item"
        >
          <div class="consent-registration__agreement consent-inline-acceptance">
            <UiSelectionControl
              id="authentication-terms"
              :model-value="termsAccepted"
              name="termsAccepted"
              :disabled="busy"
              :error="termsErrors.length > 0"
              aria-labelledby="authentication-terms-label authentication-terms-document"
              :aria-describedby="termsDescribedBy"
              @update:model-value="termsAccepted = $event"
            >
              <span id="authentication-terms-label">Я принимаю </span>
            </UiSelectionControl>
            <RouterLink
              id="authentication-terms-document"
              class="consent-document-link"
              :to="documentRoute(termsDocument)"
              @click.capture="checkDocumentLink"
              @click="openLegalDocument($event, termsDocument)"
            >
              {{ termsDocument.title }}
            </RouterLink>
          </div>
          <p
            v-if="termsErrors.length"
            id="authentication-terms-error"
            class="consent-field-error"
            role="alert"
          >
            {{ termsErrors.join(' ') }}
          </p>
        </div>

        <div
          v-if="requiresPersonalData"
          class="consent-registration__item"
        >
          <div class="consent-inline-acceptance">
            <UiSelectionControl
              id="authentication-personal-data"
              :model-value="personalDataAccepted"
              name="personalDataConsent"
              :disabled="busy"
              :error="personalDataErrors.length > 0"
              aria-labelledby="authentication-personal-label authentication-personal-document"
              :aria-describedby="personalDataDescribedBy"
              @update:model-value="personalDataAccepted = $event"
            >
              <span id="authentication-personal-label">Я даю </span>
            </UiSelectionControl>
            <RouterLink
              id="authentication-personal-document"
              class="consent-document-link"
              :to="documentRoute(pdDocument)"
              @click.capture="checkDocumentLink"
              @click="openLegalDocument($event, pdDocument)"
            >
              {{ consentStore.kindName(personalDataKind) }}
            </RouterLink>
          </div>
          <p
            v-if="personalDataErrors.length"
            id="authentication-personal-error"
            class="consent-field-error"
            role="alert"
          >
            {{ personalDataErrors.join(' ') }}
          </p>
        </div>
      </div>
      <UiAlert
        v-if="error"
        class="form-error"
        :title="errorTitle"
      >
        {{ error }}
      </UiAlert>
      <UiButton
        type="submit"
        variant="primary"
        block
        :disabled="!requirementsReady"
        :loading="busy"
      >
        Получить код
      </UiButton>
    </form>

    <form
      v-else
      ref="focusRoot"
      class="auth-form"
      @submit.prevent="submitCode"
    >
      <p>Код отправлен на {{ phone }}.</p>
      <UiField
        ref="codeField"
        v-model="code"
        name="code"
        label="Код подтверждения"
        autocomplete="one-time-code"
        inputmode="numeric"
        maxlength="16"
        :disabled="busy"
        :errors="codeErrors"
      />
      <UiAlert
        v-if="error"
        class="form-error"
        :title="errorTitle"
      >
        {{ error }}
      </UiAlert>
      <UiButton
        type="submit"
        variant="primary"
        block
        :loading="busy"
      >
        {{ isRegistration ? 'Зарегистрироваться' : 'Войти' }}
      </UiButton>
    </form>
  </UiDialog>
</template>
