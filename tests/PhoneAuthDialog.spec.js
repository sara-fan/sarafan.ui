// Copyright (C) 2026 Maxim [maxirmx] Samsonov (www.sw.consulting)
// All rights reserved.
// This file is a part of the Sarafan application

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import PhoneAuthDialog from '../src/components/PhoneAuthDialog.vue'
import ConsentCenter from '../src/components/ConsentCenter.vue'
import { useAuthenticationReturn } from '../src/stores/authenticationReturn.js'
import { createSarafanVuetify } from '../src/plugins/vuetify.js'
import { resetConsentsForTests } from '../src/stores/consents.js'
import { resetSessionForTests, useSession } from '../src/stores/session.js'
import { problemResponse, response } from './fixtures/http.js'
import { customerDto } from './fixtures/customer.js'

const authenticationOps = { steps:[
  { value:0, name:'Код подтверждения', routeAlias:'code' },
  { value:1, name:'Пользовательское соглашение', routeAlias:'agreement' },
  { value:2, name:'Регистрация', routeAlias:'registration' }
] }
const customerOps = { states:[
  { value:0, name:'Предварительный', routeAlias:'preliminary' },
  { value:1, name:'Заполненный', routeAlias:'complete' },
  { value:2, name:'Отключённый', routeAlias:'disabled' }
] }
const legalOps = { kinds:[
  { value:1, name:'Согласие на хранение и обработку персональных данных', routeAlias:'personal-data-consent' },
  { value:2, name:'Пользовательское соглашение', routeAlias:'user-agreement' },
], cookieCategories:[{ value:0, name:'Обязательные', required:true }] }
const documentIds = {
  1:'11111111-1111-1111-1111-111111111111',
  2:'22222222-2222-2222-2222-222222222222'
}
const customer = customerDto({ id:9, phone:'+79991234567', state:0, hasPhoto:false, profile:{ phone:'+79991234567' } })

function legalDocument(url) {
  const kind = Number(url.slice(url.lastIndexOf('/') + 1))
  return {
    id:documentIds[kind],
    kind,
    locale:'ru',
    title:`Документ ${kind}`,
    displayVersion:'1',
    html:'<p>Текст</p>',
    sourceHash:'a'.repeat(64),
    contentHash:String(kind).repeat(64),
    rendererVersion:'sarafan-safe-markdown-1/markdig-1.3.2',
    cookieCategories:[],
    effectiveAt:'2026-09-10T21:00:00Z',
    createdAt:'2026-09-09T12:00:00Z',
    createdBy:null,
    effectiveLocalDate:'2026-09-11',
    effectiveTimeZone:'Europe/Moscow',
    canDelete:null
  }
}

function testRouter() {
  return createRouter({
    history:createMemoryHistory(),
    routes:[
      { path:'/legal/:documentRef', name:'legal-document', component:{ template:'<main />' } },
      { path:'/:pathMatch(.*)*', component:{ template:'<main />' } }
    ]
  })
}

const mountedDialogs = []

function mountView(attachTo, modelValue = true, router = testRouter()) {
  const wrapper = mount(PhoneAuthDialog, {
    props: { modelValue },
    ...(attachTo ? { attachTo } : {}),
    global: {
      plugins: [createSarafanVuetify(), router],
      stubs: {
        VDialog: { props:['modelValue'], template:'<section v-if="modelValue"><slot /></section>' }
      }
    }
  })
  mountedDialogs.push(wrapper)
  return wrapper
}

function deferred() {
  let resolve
  const promise = new Promise(accept => { resolve = accept })
  return { promise, resolve }
}

function standardResponse(url) {
  if (url === '/api/v1/auth/ops') return response(200, authenticationOps)
  if (url === '/api/v1/customers/ops') return response(200, customerOps)
  if (url === '/api/v1/legal/ops') return response(200, legalOps)
  if (url.startsWith('/api/v1/legal/current/')) {
    return response(200, { serverNow:'2026-09-11T12:00:00Z', nextChangeAt:null, document:legalDocument(url) })
  }
  return null
}

describe('PhoneAuthDialog', () => {
  beforeEach(() => {
    resetSessionForTests()
    resetConsentsForTests()
    useAuthenticationReturn().clear()
  })

  afterEach(() => {
    for (const wrapper of mountedDialogs.splice(0)) wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('focuses the phone field after an empty submission', async () => {
    const wrapper = mountView(globalThis.document.body)
    wrapper.get('button[type="submit"]').element.focus()
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(globalThis.document.activeElement).toBe(wrapper.get('input[name="phone"]').element)
    wrapper.unmount()
  })

  it('does not restore phone focus for a failure after the dialog closes', async () => {
    const pending = deferred()
    vi.stubGlobal('fetch', vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return pending.promise
      throw new Error(`Unexpected request: ${url}`)
    }))
    const wrapper = mountView(globalThis.document.body)
    const phoneInput = wrapper.get('input[name="phone"]')
    const focus = vi.spyOn(phoneInput.element, 'focus')
    await phoneInput.setValue('892100011')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ modelValue:false })
    pending.resolve(problemResponse(400, 'invalid-phone'))
    await flushPromises()
    expect(focus).not.toHaveBeenCalled()
    focus.mockRestore()
    wrapper.unmount()
  })

  it.each([false, true])('discards pre-navigation focus work (return to origin: %s) and focuses a new attempt', async returnToOrigin => {
    const router = testRouter()
    await router.push('/')
    const pending = deferred()
    const resolvePhone = vi.fn().mockReturnValueOnce(pending.promise)
      .mockImplementation(() => Promise.resolve(problemResponse(400, 'invalid-phone')))
    vi.stubGlobal('fetch', vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return resolvePhone()
      throw new Error(`Unexpected request: ${url}`)
    }))
    const wrapper = mountView(globalThis.document.body, true, router)
    const phoneInput = wrapper.get('input[name="phone"]')
    const focus = vi.spyOn(phoneInput.element, 'focus')
    try {
      await phoneInput.setValue('892100011')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      expect(resolvePhone).toHaveBeenCalledTimes(1)
      await router.push('/another-page')
      if (returnToOrigin) await router.push('/')
      pending.resolve(problemResponse(400, 'invalid-phone'))
      await flushPromises()
      expect(wrapper.props('modelValue')).toBe(true)
      expect(phoneInput.element.disabled).toBe(false)
      expect(focus).not.toHaveBeenCalled()
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      expect(focus).toHaveBeenCalledTimes(1)
      expect(globalThis.document.activeElement).toBe(phoneInput.element)
    } finally {
      focus.mockRestore()
      wrapper.unmount()
    }
  })

  it('uses the direct code flow for an active customer without exposing a mode selector', async () => {
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      if (url === '/api/v1/auth/code/verify') return Promise.resolve(response(200, {
        accessToken:'token', expiresAt:'2026-09-11T12:15:00Z', customer
      }))
      throw new Error(`Unexpected request: ${url} ${options?.method}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    expect(wrapper.find('[role="tablist"]').exists()).toBe(false)
    await wrapper.get('input[name="phone"]').setValue('  +7 999 123-45-67  ')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('input[name="code"]').exists()).toBe(true)
    expect(wrapper.find('.auth-back').exists()).toBe(false)
    expect(JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/phone/resolve'))[1].body)).toEqual({
      phone:'+7 999 123-45-67'
    })
    expect(JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/code/request'))[1].body)).toEqual({
      phone:'+7 999 123-45-67'
    })

    await wrapper.get('input[name="code"]').setValue(' 4567 ')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    const verifyBody = JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/code/verify'))[1].body)
    expect(verifyBody).toEqual({ phone:'+7 999 123-45-67', code:'4567' })
    expect(useSession().customer.value).toEqual(customer)
    expect(wrapper.emitted('authenticated')).toHaveLength(1)

    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
  })

  it.each(['verification', 'restoration'])('clears the stale %s notice when the dialog reopens', async failure => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      if (url === '/api/v1/auth/code/verify' || url === '/api/v1/auth/refresh') {
        return Promise.resolve(problemResponse(503, 'service-unavailable'))
      }
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const session = useSession()
    if (failure === 'restoration') await session.restoreSession()
    const wrapper = mountView()
    if (failure === 'verification') {
      await wrapper.get('input[name="phone"]').setValue('+79991234567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      await wrapper.get('input[name="code"]').setValue('4567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
    }
    expect(wrapper.get('.form-error').text()).toBe('Сервис временно недоступен. Пожалуйста, повторите позже')
    expect(session.notice.value).toBe('Сервис временно недоступен. Пожалуйста, повторите позже')
    const requestCount = fetch.mock.calls.length

    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    await flushPromises()

    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('.form-error').exists()).toBe(false)
    expect(session.notice.value).toBe('')
    expect(session.customer.value).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(requestCount)
  })

  it('preserves restoration failure on the first opening of an initially hidden dialog', async () => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/refresh') return Promise.resolve(problemResponse(503, 'service-unavailable'))
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView(undefined, false)
    await useSession().restoreSession()
    await wrapper.setProps({ modelValue:true })
    await flushPromises()
    expect(wrapper.get('.form-error').text()).toBe('Сервис временно недоступен. Пожалуйста, повторите позже')
    expect(useSession().notice.value).toBe('Сервис временно недоступен. Пожалуйста, повторите позже')

    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    expect(wrapper.find('.form-error').exists()).toBe(false)
    expect(useSession().notice.value).toBe('')
  })

  it('focuses the confirmation code field when the code step opens', async () => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') {
        return Promise.resolve(response(202, { onboardingToken:null }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView(globalThis.document.body)

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(globalThis.document.activeElement).toBe(wrapper.get('input[name="code"]').element)
    wrapper.unmount()
  })

  it('ignores a phone resolution completed after the dialog is reopened', async () => {
    const pending = deferred()
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return pending.promise
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    pending.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
    await flushPromises()

    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(fetch.mock.calls.some(([url]) => url.startsWith('/api/v1/legal/current/'))).toBe(false)
  })

  it.each(['close', 'replacement', 'unmount'])('aborts phone resolution on dialog %s', async action => {
    const signals = []
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        signals.push(options.signal)
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort',
            () => reject(new globalThis.DOMException('Aborted', 'AbortError')), { once:true })
        })
      }
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)

    if (action === 'unmount') wrapper.unmount()
    else if (action === 'replacement') await wrapper.get('.auth-form').trigger('submit')
    else await wrapper.setProps({ modelValue:false })
    await flushPromises()

    expect(signals[0].aborted).toBe(true)
    expect(fetch.mock.calls.some(([url]) => url === '/api/v1/auth/code/request')).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    if (action === 'replacement') {
      expect(signals).toHaveLength(2)
      expect(signals[1].aborted).toBe(false)
      expect(wrapper.get('input[name="phone"]').attributes('disabled')).toBeDefined()
      await wrapper.setProps({ modelValue:false })
      expect(signals[1].aborted).toBe(true)
    }
    if (action !== 'unmount') {
      await wrapper.setProps({ modelValue:true })
      await flushPromises()
      expect(wrapper.get('input[name="phone"]').element.value).toBe('')
      expect(wrapper.find('.form-error').exists()).toBe(false)
      expect(wrapper.find('input[name="code"]').exists()).toBe(false)
    }
  })

  it('resolves only the reopened phone after shared authentication Ops finish loading', async () => {
    const pendingOps = deferred()
    const fetch = vi.fn(url => {
      if (url === '/api/v1/auth/ops') return pendingOps.promise
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    await wrapper.get('input[name="phone"]').setValue('+79991234568')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    pendingOps.resolve(response(200, authenticationOps))
    await flushPromises()

    const resolutions = fetch.mock.calls.filter(([url]) => url === '/api/v1/auth/phone/resolve')
    expect(resolutions).toHaveLength(1)
    expect(JSON.parse(resolutions[0][1].body)).toEqual({ phone:'+79991234568' })
    expect(wrapper.find('input[name="code"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('+79991234568')
    expect(wrapper.find('.form-error').exists()).toBe(false)
  })

  it('ignores legal documents completed after the dialog is reopened', async () => {
    const pendingAgreement = deferred()
    const pendingPersonal = deferred()
    const fetch = vi.fn(url => {
      if (url === '/api/v1/legal/current/2') return pendingAgreement.promise
      if (url === '/api/v1/legal/current/1') return pendingPersonal.promise
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    pendingAgreement.resolve(standardResponse('/api/v1/legal/current/2'))
    pendingPersonal.resolve(standardResponse('/api/v1/legal/current/1'))
    await flushPromises()

    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
  })

  it('stops a stale requirements load after the legal Ops request completes', async () => {
    const pendingOps = deferred()
    const fetch = vi.fn(url => {
      if (url === '/api/v1/legal/ops') return pendingOps.promise
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    pendingOps.resolve(response(200, legalOps))
    await flushPromises()

    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(fetch.mock.calls.some(([url]) => url.startsWith('/api/v1/legal/current/'))).toBe(false)
  })

  it('aborts a direct code request when the dialog is reopened', async () => {
    let requestSignal = null
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') {
        requestSignal = options.signal
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => reject(new globalThis.DOMException('Aborted', 'AbortError')),
            { once:true }
          )
        })
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(requestSignal).not.toBeNull()

    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    await flushPromises()

    expect(requestSignal.aborted).toBe(true)
    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
  })

  it('aborts a requirements code request when the dialog is reopened', async () => {
    let requestSignal = null
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      if (url === '/api/v1/auth/code/request') {
        requestSignal = options.signal
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => reject(new globalThis.DOMException('Aborted', 'AbortError')),
            { once:true }
          )
        })
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(requestSignal).not.toBeNull()

    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    await flushPromises()

    expect(requestSignal.aborted).toBe(true)
    expect(wrapper.get('input[name="phone"]').element.value).toBe('')
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
  })

  it('does not let a stale verification replace the session from a reopened dialog', async () => {
    const pendingVerification = deferred()
    const firstCustomer = customerDto({ id:8, phone:'+79991234568' })
    const currentCustomer = customerDto({ id:9, phone:'+79991234569' })
    let staleVerificationSignal = null
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      if (url === '/api/v1/auth/code/verify') {
        const body = JSON.parse(options.body)
        if (body.phone === firstCustomer.phone) {
          staleVerificationSignal = options.signal
          return new Promise((resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => reject(new globalThis.DOMException('Aborted', 'AbortError')),
              { once:true }
            )
            pendingVerification.promise.then(resolve, reject)
          })
        }
        return Promise.resolve(response(200, {
              accessToken:'current-token', expiresAt:'2026-09-11T12:15:00Z', customer:currentCustomer
            }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue(firstCustomer.phone)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('input[name="code"]').setValue('4568')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    await wrapper.setProps({ modelValue:false })
    await wrapper.setProps({ modelValue:true })
    expect(staleVerificationSignal?.aborted).toBe(true)
    await wrapper.get('input[name="phone"]').setValue(currentCustomer.phone)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('input[name="code"]').setValue('4569')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(useSession().customer.value).toEqual(currentCustomer)

    pendingVerification.resolve(response(200, {
      accessToken:'stale-token', expiresAt:'2026-09-11T12:15:00Z', customer:firstCustomer
    }))
    await flushPromises()

    expect(useSession().customer.value).toEqual(currentCustomer)
  })

  it('uses the agreement title and the Ops personal-data name at registration', async () => {
    const agreementName = 'Условия сервиса из каталога'
    const personalDataName = 'Согласие на данные из каталога'
    const fetch = vi.fn(url => {
      if (url === '/api/v1/legal/ops') return Promise.resolve(response(200, {
        ...legalOps,
        kinds:legalOps.kinds.map(item => ({ ...item,
          name:item.value === 2 ? agreementName : item.value === 1 ? personalDataName : item.name
        }))
      }))
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('h2').text()).toBe('Регистрация')
    expect(wrapper.find('.auth-form > p').exists()).toBe(false)
    expect(wrapper.find('.consent-registration small').exists()).toBe(false)
    expect(wrapper.findAll('.consent-document-link').map(item => item.text())).toEqual([
      'Документ 2', personalDataName
    ])
    expect(wrapper.get('.consent-registration__agreement').text().replace(/\s+/gu, ' ').trim()).toBe('Я принимаю Документ 2')
    expect(wrapper.get('#authentication-personal-data').attributes('aria-labelledby'))
      .toBe('authentication-personal-label authentication-personal-document')
    expect(wrapper.get('#authentication-personal-document').element.closest('label')).toBeNull()
  })

  it('links the current agreement title at login', async () => {
    const title = 'Публичная оферта Сарафана'
    const fetch = vi.fn(url => {
      if (url === '/api/v1/legal/current/2') return Promise.resolve(response(200, {
        serverNow:'2026-09-11T12:00:00Z', nextChangeAt:null, document:{ ...legalDocument(url), title }
      }))
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:1, requiredDocumentKinds:[2] }))
      }
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('h2').text()).toBe('Подтверждение документов')
    expect(wrapper.find('.auth-form > p').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Версия 1')
    expect(wrapper.get('#authentication-terms-document').text()).toBe(title)
  })

  it.each(['open', 'reading', 'submit', 'link', 'failed', 'direct', 'malformed'])('refreshes a scheduled agreement change while %s', async mode => {
    const router = testRouter()
    await router.push('/')
    const newId = 'c0ffee00-0000-4000-8000-000000000002'
    let reads = 0
    let resolutions = 0
    const fetch = vi.fn(url => {
      if (url === '/api/v1/auth/phone/resolve') {
        resolutions++
        if ((mode === 'direct' || mode === 'malformed') && resolutions > 1) {
          return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:mode === 'direct' ? [] : [2] }))
        }
        return Promise.resolve(response(200, {
          nextStep:1, requiredDocumentKinds:mode === 'open' ? (resolutions === 1 ? [1] : [2, 1]) : [2]
        }))
      }
      if (url === '/api/v1/legal/current/2' || (mode === 'open' && resolutions === 1 && url === '/api/v1/legal/current/1')) {
        reads++
        if (reads > 1 && mode === 'failed') throw new Error('Offline')
        return Promise.resolve(response(200, reads === 1 ? {
          serverNow:'2026-09-11T12:00:00Z', nextChangeAt:'2026-09-11T12:00:01Z', document:legalDocument(url)
        } : {
          serverNow:'2026-09-11T12:00:01Z', nextChangeAt:null,
          document:{ ...legalDocument(url), id:newId, title:'Новая оферта', displayVersion:'2' }
        }))
      }
      return Promise.resolve(standardResponse(url))
    })
    vi.stubGlobal('fetch', fetch)
    vi.useFakeTimers({ toFake:['setTimeout', 'clearTimeout', 'performance'] })
    const wrapper = mountView(undefined, true, router)
    try {
      await wrapper.get('input[name="phone"]').setValue('+79991234567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      await wrapper.get('input[type="checkbox"]').setValue(true)
      if (mode === 'reading') {
        await wrapper.get('#authentication-terms-document').trigger('click')
        await flushPromises()
        await wrapper.setProps({ modelValue:false })
      }
      if (mode === 'submit' || mode === 'link') {
        vi.spyOn(globalThis.performance, 'now').mockReturnValue(1001)
        if (mode === 'link') {
          await wrapper.get('#authentication-terms-document').trigger('click')
          await flushPromises()
          expect(router.currentRoute.value.fullPath).toBe('/')
          expect(wrapper.emitted('update:modelValue')).toBeUndefined()
        } else await wrapper.get('.auth-form').trigger('submit')
      } else await vi.advanceTimersByTimeAsync(1000)
      if (mode === 'reading') {
        expect(reads).toBe(1)
        await router.push('/')
        await flushPromises()
        await wrapper.setProps({ modelValue:true })
      }
      await flushPromises()
      expect(resolutions).toBe(2)
      expect(reads).toBe(mode === 'direct' || mode === 'malformed' ? 1 : 2)
      expect(fetch.mock.calls.some(([url]) => url.endsWith('/code/request'))).toBe(false)
      if (mode === 'failed' || mode === 'direct' || mode === 'malformed') {
        expect(wrapper.find('.form-error').exists()).toBe(mode !== 'direct')
        expect(wrapper.find('#authentication-terms-document').exists()).toBe(false)
        expect(wrapper.get('input[name="phone"]').element.value).toBeTruthy()
      } else {
        const link = wrapper.get('#authentication-terms-document')
        expect(link.text()).toBe('Новая оферта')
        expect(link.attributes('href')).toBe('/legal/' + newId)
        expect(wrapper.get('#authentication-terms').element.checked).toBe(false)
      }
    } finally {
      wrapper.unmount()
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('blocks expired links during code requests and ignores late refresh errors after closing', async () => {
    const router = testRouter()
    await router.push('/')
    const code = deferred()
    const refresh = deferred()
    let reads = 0
    vi.stubGlobal('fetch', vi.fn(url => {
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, {
        nextStep:1, requiredDocumentKinds:[2]
      }))
      if (url === '/api/v1/auth/code/request') return code.promise
      if (url === '/api/v1/legal/current/2') {
        if (++reads > 1) return refresh.promise
        return Promise.resolve(response(200, {
          serverNow:'2026-09-11T12:00:00Z', nextChangeAt:'2026-09-11T12:00:01Z', document:legalDocument(url)
        }))
      }
      return Promise.resolve(standardResponse(url))
    }))
    vi.useFakeTimers({ toFake:['setTimeout', 'clearTimeout', 'performance'] })
    const wrapper = mountView(undefined, true, router)
    try {
      await wrapper.get('input[name="phone"]').setValue('+79991234567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      await wrapper.get('#authentication-terms').setValue(true)
      await wrapper.get('.auth-form').trigger('submit')
      await vi.advanceTimersByTimeAsync(1000)
      await wrapper.get('#authentication-terms-document').trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/')
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      expect(reads).toBe(1)

      code.resolve(problemResponse(400, 'invalid-input'))
      await flushPromises()
      expect(reads).toBe(2)
      await wrapper.setProps({ modelValue:false })
      await wrapper.setProps({ modelValue:true })
      await wrapper.get('input[name="phone"]').setValue('+79991234568')
      refresh.resolve(problemResponse(400, 'invalid-input', { detail:'Ошибка предыдущей сессии' }))
      await flushPromises()
      expect(wrapper.text()).not.toContain('Ошибка предыдущей сессии')
      expect(wrapper.get('input[name="phone"]').element.value.replace(/\D/gu, '')).toBe('79991234568')
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('opens the current agreement from a focusable link without accepting it', async () => {
    const router = testRouter()
    await router.push('/')
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:1, requiredDocumentKinds:[2] }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView(document.body, true, router)
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    const checkbox = wrapper.get('#authentication-terms')
    const link = wrapper.get('#authentication-terms-document')
    expect(checkbox.attributes('aria-labelledby')).toBe('authentication-terms-label authentication-terms-document')
    expect(checkbox.attributes('aria-describedby')).toBeUndefined()
    expect(link.text()).toBe('Документ 2')
    expect(link.attributes('href')).toBe(`/legal/${documentIds[2]}`)
    expect(link.element.closest('label')).toBeNull()
    expect(link.element.tabIndex).toBe(0)
    link.element.focus()
    expect(document.activeElement).toBe(link.element)
    await link.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.params.documentRef).toBe(documentIds[2])
    expect(checkbox.element.checked).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toContainEqual([false])
    wrapper.unmount()
  })

  it('opens the current personal-data consent without selecting its registration checkbox', async () => {
    const router = testRouter()
    await router.push('/')
    vi.stubGlobal('fetch', vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[1] }))
      }
      throw new Error(`Unexpected request: ${url}`)
    }))
    const wrapper = mountView(document.body, true, router)
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    const checkbox = wrapper.get('#authentication-personal-data')
    const link = wrapper.get('#authentication-personal-document')
    expect(wrapper.get('h2').text()).toBe('Регистрация')
    expect(checkbox.attributes('aria-labelledby')).toBe('authentication-personal-label authentication-personal-document')
    expect(link.attributes('href')).toBe(`/legal/${documentIds[1]}`)
    expect(link.element.closest('label')).toBeNull()
    expect(link.element.tabIndex).toBe(0)
    link.element.focus()
    expect(document.activeElement).toBe(link.element)
    await link.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.params.documentRef).toBe(documentIds[1])
    expect(checkbox.element.checked).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toContainEqual([false])
    wrapper.unmount()
  })

  it.each([
    { nextStep:1, required:[2], documentKind:2 },
    { nextStep:2, required:[2, 1], documentKind:1 },
    { nextStep:2, required:[2, 1], documentKind:2 },
    { nextStep:2, required:[2, 1], documentKind:1, failedDocument:true },
    { nextStep:2, required:[2, 1], documentKind:1, sameDocumentOrigin:true },
    { nextStep:1, required:[2], documentKind:2, parentRemainsOpen:true }
  ])('restores the same requirements and choices after reading a document %#', async scenario => {
    const router = testRouter()
    const origin = scenario.sameDocumentOrigin ? '/legal/' + documentIds[scenario.documentKind] : '/'
    await router.push(origin)
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, {
        nextStep:scenario.nextStep, requiredDocumentKinds:scenario.required
      }))
      if (url === '/api/v1/legal/documents/' + documentIds[scenario.documentKind]) {
        if (scenario.failedDocument) throw new Error('Network failure')
        return Promise.resolve(response(200, legalDocument('/current/' + scenario.documentKind)))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, {
        onboardingToken:'synthetic-onboarding-receipt-at-least-32-characters'
      }))
      throw new Error('Unexpected request: ' + url)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView(undefined, true, router)
    let reader
    try {
      await wrapper.get('input[name="phone"]').setValue('+79991234567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      const otherCheckbox = scenario.documentKind === 1 ? '#authentication-terms' : '#authentication-personal-data'
      if (wrapper.find(otherCheckbox).exists()) await wrapper.get(otherCheckbox).setValue(true)
      const choices = wrapper.findAll('input[type="checkbox"]').map(item => item.element.checked)
      const link = scenario.documentKind === 1 ? '#authentication-personal-document' : '#authentication-terms-document'
      await wrapper.get(link).trigger('click')
      await flushPromises()
      if (!scenario.parentRemainsOpen) await wrapper.setProps({ modelValue:false })
      expect(router.currentRoute.value.query).toEqual({})
      expect(router.currentRoute.value.fullPath).not.toContain('79991234567')
      reader = mount(ConsentCenter, {
        props:{ mode:'legal' },
        global:{ plugins:[router, createSarafanVuetify()], stubs:{ VDialog:{ props:['modelValue'], template:'<section v-if="modelValue"><slot /></section>' } } }
      })
      await flushPromises()
      expect(reader.findAll('button').some(item => item.text().startsWith('Вернуться'))).toBe(false)
      expect(router.currentRoute.value.hash).toBe(scenario.sameDocumentOrigin ? '#document-content' : '')
      router.back()
      await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe(origin))
      await flushPromises()
      expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([!scenario.parentRemainsOpen])
      if (!scenario.parentRemainsOpen) await wrapper.setProps({ modelValue:true })
      await flushPromises()
      expect(wrapper.get('h2').text()).toBe(scenario.nextStep === 2 ? 'Регистрация' : 'Подтверждение документов')
      expect(wrapper.findAll('input[type="checkbox"]').map(item => item.element.checked)).toEqual(choices)
      expect(fetch.mock.calls.filter(([url]) => url === '/api/v1/auth/phone/resolve')).toHaveLength(1)
      expect(fetch.mock.calls.some(([url]) => url === '/api/v1/auth/code/request')).toBe(false)
      for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      const body = JSON.parse(fetch.mock.calls.find(([url]) => url === '/api/v1/auth/code/request')[1].body)
      expect(body.phone).toBe('+79991234567')
      expect(body.termsDocumentId).toBe(documentIds[2])
      expect(wrapper.get('h2').text()).toBe('Введите код')
    } finally {
      reader?.unmount()
      wrapper.unmount()
    }
  })

  it('restores product authentication after its dialog unmounts without reopening the global dialog', async () => {
    const router = testRouter()
    await router.push('/product')
    vi.stubGlobal('fetch', vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      throw new Error('Unexpected request: ' + url)
    }))
    const wrapper = mountView(undefined, true, router)
    await wrapper.setProps({ returnContext:'product' })
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('#authentication-terms').setValue(true)
    await wrapper.get('#authentication-personal-document').trigger('click')
    await flushPromises()
    const globalDialog = mountView(undefined, false, router)
    wrapper.unmount()
    expect(useAuthenticationReturn().visit.value?.owner).toBe('product')
    await router.push('/product')
    expect(useAuthenticationReturn().visit.value?.owner).toBe('product')
    expect(globalDialog.emitted('update:modelValue')).toBeUndefined()
    const updateModel = vi.fn()
    const returned = mount(PhoneAuthDialog, {
      props:{ modelValue:false, returnContext:'product', 'onUpdate:modelValue':updateModel },
      global:{ plugins:[router, createSarafanVuetify()], stubs:{ VDialog:{ props:['modelValue'], template:'<section v-if="modelValue"><slot /></section>' } } }
    })
    try {
      expect(updateModel).toHaveBeenCalledWith(true)
      await returned.setProps({ modelValue:true })
      expect(returned.get('h2').text()).toBe('Регистрация')
      expect(returned.get('#authentication-terms').element.checked).toBe(true)
      expect(returned.get('#authentication-personal-data').element.checked).toBe(false)
      await returned.setProps({ modelValue:false })
      await returned.setProps({ modelValue:true })
      expect(returned.get('input[name="phone"]').element.value).toBe('')
    } finally { returned.unmount(); globalDialog.unmount() }
  })

  it.each(['unrelated-route', 'identity-change'])('discards the suspended authentication after %s', async reason => {
    const router = testRouter()
    await router.push('/')
    vi.stubGlobal('fetch', vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, { nextStep:1, requiredDocumentKinds:[2] }))
      throw new Error('Unexpected request: ' + url)
    }))
    const wrapper = mountView(undefined, true, router)
    try {
      await wrapper.get('input[name="phone"]').setValue('+79991234567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      await wrapper.get('#authentication-terms-document').trigger('click')
      await flushPromises()
      await wrapper.setProps({ modelValue:false })
      if (reason === 'identity-change') {
        vi.mocked(globalThis.fetch).mockImplementationOnce(() => Promise.resolve(response(200, {
          accessToken:'token', expiresAt:'2026-09-11T12:15:00Z', customer
        })))
        await useSession().verifyCode({ phone:'+79991234567', code:'4567' })
      }
      else await router.push('/elsewhere')
      await flushPromises()
      await router.push('/')
      expect(wrapper.emitted('update:modelValue')).not.toContainEqual([true])
      expect(useAuthenticationReturn().visit.value).toBeNull()
    } finally { wrapper.unmount() }
  })

  it('keeps authentication open when a document is opened in another tab', async () => {
    const router = testRouter()
    await router.push('/')
    vi.stubGlobal('fetch', vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, { nextStep:1, requiredDocumentKinds:[2] }))
      throw new Error('Unexpected request: ' + url)
    }))
    const wrapper = mountView(undefined, true, router)
    try {
      await wrapper.get('input[name="phone"]').setValue('+79991234567')
      await wrapper.get('.auth-form').trigger('submit')
      await flushPromises()
      const link = wrapper.get('#authentication-terms-document')
      link.element.addEventListener('click', event => event.preventDefault())
      await link.trigger('click', { ctrlKey:true })
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      expect(useAuthenticationReturn().visit.value).toBeNull()
      expect(router.currentRoute.value.fullPath).toBe('/')
    } finally { wrapper.unmount() }
  })

  it('does not restore a saved authentication step belonging to another identity', async () => {
    const router = testRouter()
    await router.push('/')
    useAuthenticationReturn().save({ owner:'global', originPath:'/', documentPath:'/legal/' + documentIds[2], customerId:9, state:{ phone:'+79991234567' } })
    const wrapper = mountView(undefined, false, router)
    try {
      expect(useAuthenticationReturn().visit.value).toBeNull()
      await wrapper.setProps({ modelValue:true })
      expect(wrapper.get('input[name="phone"]').element.value).toBe('')
      expect(wrapper.get('h2').text()).toBe('Вход или регистрация')
    } finally { wrapper.unmount() }
  })

  it('gradually changes an unknown phone to registration and sends both exact consents', async () => {
    const receipt = 'synthetic-onboarding-receipt-at-least-32-characters'
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:receipt }))
      if (url === '/api/v1/auth/code/verify') return Promise.resolve(response(200, {
        accessToken:'token', expiresAt:'2026-09-11T12:15:00Z', customer
      }))
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('h2').text()).toBe('Регистрация')
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(2)
    expect(wrapper.findAll('.consent-document-link')).toHaveLength(2)
    expect(wrapper.get('.consent-registration__agreement').text().replace(/\s+/gu, ' ').trim()).toBe('Я принимаю Документ 2')
    expect(wrapper.get('#authentication-personal-document').text()).toBe('Согласие на хранение и обработку персональных данных')
    expect(wrapper.text()).toContain('Я даю Согласие на хранение и обработку персональных данных')
    expect(wrapper.text()).not.toContain('Для номера +79991234567 нужна регистрация')
    expect(wrapper.text()).not.toContain('Версия 1')

    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    const requestBody = JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/code/request'))[1].body)
    expect(requestBody).toEqual({
      phone:'+79991234567',
      termsAccepted:true,
      termsDocumentId:documentIds[2],
      personalDataConsent:{
        documentId:documentIds[1],
        contentHash:'1'.repeat(64),
        decision:'grant',
        idempotencyKey:expect.any(String)
      }
    })
    expect(requestBody).not.toHaveProperty('purpose')

    await wrapper.get('input[name="code"]').setValue('4567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/code/verify'))[1].body)).toEqual({
      phone:'+79991234567', code:'4567', onboardingToken:receipt
    })
  })

  it.each([
    { title:'unknown legal kind', nextStep:2, required:[2, 99] },
    { title:'agreement with an unrelated document', nextStep:1, required:[3] },
    { title:'agreement without documents', nextStep:1, required:[] },
    { title:'registration without personal-data consent', nextStep:2, required:[2] },
    { title:'registration with an unrelated document', nextStep:2, required:[1, 4] },
    { title:'code flow with documents', nextStep:0, required:[2] },
    { title:'registration without documents', nextStep:2, required:[] }
  ])('fails closed on $title', async scenario => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, {
          nextStep:scenario.nextStep,
          requiredDocumentKinds:scenario.required
        }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('input[name="phone"]').exists()).toBe(true)
    expect(wrapper.find('.form-error').exists()).toBe(true)
  })

  it.each([
    {
      title:'network',
      message:'Сервис временно недоступен. Пожалуйста, повторите позже',
      legalResponse:() => Promise.reject(new TypeError('private network failure'))
    },
    {
      title:'protocol',
      message:'Сервис временно недоступен. Пожалуйста, повторите позже',
      legalResponse:() => Promise.resolve(response(200, {
        serverNow:'2026-09-11T12:00:00Z', nextChangeAt:null, document:{ id:'bad' }
      }))
    },
    {
      title:'server',
      message:'Сервис временно недоступен. Пожалуйста, повторите позже',
      legalResponse:() => Promise.resolve(problemResponse(503, 'service-unavailable', {
        detail:'Внутренняя ошибка Core.'
      }))
    }
  ])('presents a $title legal-document failure as authentication service unavailability', async scenario => {
    const fetch = vi.fn(url => {
      if (url === '/api/v1/legal/current/2') return scenario.legalResponse()
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:1, requiredDocumentKinds:[2] }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('.form-error').text()).toBe(scenario.message)
    expect(wrapper.get('.form-error').text()).not.toContain('неподдерживаемом формате')
    expect(wrapper.get('input[name="phone"]').element.value).toBe('+79991234567')
  })

  it.each([
    { title:'agreement', nextStep:1, required:[2], missingKind:2 },
    { title:'personal-data consent', nextStep:2, required:[1], missingKind:1 }
  ])('rejects a missing current $title document', async scenario => {
    const fetch = vi.fn(url => {
      if (url === `/api/v1/legal/current/${scenario.missingKind}`) {
        return Promise.resolve(response(200, {
          serverNow:'2026-09-11T12:00:00Z', nextChangeAt:null, document:null
        }))
      }
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, {
          nextStep:scenario.nextStep,
          requiredDocumentKinds:scenario.required
        }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('input[name="phone"]').exists()).toBe(true)
    expect(wrapper.get('.form-error').text()).toContain('Нет действующих документов')
  })

  it('rejects an onboarding receipt for the direct code flow', async () => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') {
        return Promise.resolve(response(202, {
          onboardingToken:'unexpected-onboarding-receipt-at-least-32-characters'
        }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('input[name="phone"]').exists()).toBe(true)
    expect(wrapper.find('.form-error').exists()).toBe(true)
  })

  it.each([
    { nextStep:1, required:[2], title:'Подтверждение документов', checkbox:'authentication-terms', omitted:'personalDataConsent' },
    { nextStep:1, required:[1], title:'Подтверждение документов', checkbox:'authentication-personal-data', omitted:'termsAccepted' },
    { nextStep:2, required:[1], title:'Регистрация', checkbox:'authentication-personal-data', omitted:'termsAccepted' }
  ])('renders only the requirements selected by Ops for $title', async scenario => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:scenario.nextStep, requiredDocumentKinds:scenario.required }))
      }
      if (url === '/api/v1/auth/code/request') {
        return Promise.resolve(response(202, { onboardingToken:'synthetic-onboarding-receipt-at-least-32-characters' }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('h2').text()).toBe(scenario.title)
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(1)
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    await wrapper.get(`#${scenario.checkbox}`).setValue(true)
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(false)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    const body = JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/code/request'))[1].body)
    expect(body).not.toHaveProperty(scenario.omitted)
  })

  it.each([1, 2])('keeps flow %s disabled until both required documents are accepted', async nextStep => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep, requiredDocumentKinds:[2, 1] }))
      }
      if (url === '/api/v1/auth/code/request') {
        return Promise.resolve(response(202, { onboardingToken:'synthetic-onboarding-receipt-at-least-32-characters' }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    const button = wrapper.get('button[type="submit"]')
    expect(button.element.disabled).toBe(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('#authentication-terms-error').exists()).toBe(false)
    expect(wrapper.find('#authentication-personal-error').exists()).toBe(false)
    expect(wrapper.find('.form-error').exists()).toBe(false)
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/code/request'))).toBe(false)

    await wrapper.get('#authentication-terms').setValue(true)
    expect(button.element.disabled).toBe(true)
    await wrapper.get('#authentication-personal-data').setValue(true)
    expect(button.element.disabled).toBe(false)
    await wrapper.get('#authentication-terms').setValue(false)
    expect(button.element.disabled).toBe(true)
    await wrapper.get('#authentication-terms').setValue(true)
    expect(button.element.disabled).toBe(false)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/code/request'))).toHaveLength(1)
  })

  it('presents a failed requirements request and preserves selections and its retry key', async () => {
    let requests = 0
    const requestBodies = []
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      if (url === '/api/v1/auth/code/request') {
        requests++
        requestBodies.push(JSON.parse(options.body))
        return Promise.resolve(requests === 1
          ? problemResponse(400, 'validation-failed', { detail:'Повторите отправку кода.', errors:{
            personalDataConsent:['Проверьте согласие.'],
            'personalDataConsent.ContentHash':['Проверьте версию документа.', 'Проверьте согласие.'],
            'PersonalDataConsent.Decision':['Подтвердите решение.'],
            'personalDataConsent.Categories[0]':['Проверьте категории.'],
            personalDataConsentOther:['Не относится к согласию.']
          } })
          : response(202, { onboardingToken:'synthetic-onboarding-receipt-at-least-32-characters' }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)

    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('.form-error').text()).toContain('Повторите отправку кода')
    expect(wrapper.get('#authentication-personal-error').text()).toBe(
      'Проверьте согласие. Проверьте версию документа. Подтвердите решение. Проверьте категории.'
    )
    expect(wrapper.get('#authentication-personal-data').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('#authentication-personal-data').attributes('aria-describedby')).toContain('authentication-personal-error')
    expect(wrapper.find('#authentication-terms-error').exists()).toBe(false)
    expect(wrapper.findAll('input[type="checkbox"]').every(item => item.element.checked)).toBe(true)

    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(requestBodies[1].personalDataConsent.idempotencyKey)
      .toBe(requestBodies[0].personalDataConsent.idempotencyKey)
    expect(wrapper.find('input[name="code"]').exists()).toBe(true)
  })

  it('re-resolves when requirements become a direct code flow during code request', async () => {
    let resolves = 0
    const requestBodies = []
    const fetch = vi.fn((url, options) => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves++
        return Promise.resolve(response(200, resolves === 1
          ? { nextStep:2, requiredDocumentKinds:[2, 1] }
          : { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') {
        requestBodies.push(JSON.parse(options.body))
        return Promise.resolve(requestBodies.length === 1
          ? problemResponse(400, 'invalid-auth-request')
          : response(202, { onboardingToken:null }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(resolves).toBe(2)
    expect(requestBodies).toHaveLength(2)
    expect(requestBodies[0]).toMatchObject({ termsAccepted:true, personalDataConsent:{ decision:'grant' } })
    expect(requestBodies[1]).toEqual({ phone:'+79991234567' })
    expect(wrapper.get('h2').text()).toBe('Введите код')
    expect(wrapper.find('input[name="code"]').exists()).toBe(true)
  })

  it('validates an empty phone locally and exposes the field error', async () => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('.form-error').text()).toContain('Введите номер телефона')
    expect(wrapper.text()).toContain('Введите номер телефона')
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/phone/resolve'))).toBe(false)
  })

  it('re-resolves the retained phone when an automatic code request reports changed requirements', async () => {
    let resolves = 0
    let requests = 0
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves++
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') {
        requests++
        return Promise.resolve(requests === 1
          ? problemResponse(409, 'authentication-requirements-changed')
          : response(202, { onboardingToken:null }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('input[name="code"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('+79991234567')
    expect(resolves).toBe(2)
    expect(requests).toBe(2)
  })

  it('reloads requirements and clears confirmations when the consent version changes during code request', async () => {
    let resolves = 0
    let documentReads = 0
    const fetch = vi.fn(url => {
      if (url.startsWith('/api/v1/legal/current/')) {
        documentReads++
        return Promise.resolve(standardResponse(url))
      }
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves++
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      if (url === '/api/v1/auth/code/request') {
        return Promise.resolve(problemResponse(409, 'consent-version-changed'))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.vm.$.setupState.phone).toBe('+79991234567')
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(2)
    expect(wrapper.findAll('input[type="checkbox"]').every(item => !item.element.checked)).toBe(true)
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
    expect(resolves).toBe(2)
    expect(documentReads).toBe(4)
  })

  it('reloads requirements and clears the receipt when onboarding consent expires during verification', async () => {
    let resolves = 0
    let documentReads = 0
    const fetch = vi.fn(url => {
      if (url.startsWith('/api/v1/legal/current/')) {
        documentReads++
        return Promise.resolve(standardResponse(url))
      }
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves++
        return Promise.resolve(response(200, { nextStep:2, requiredDocumentKinds:[2, 1] }))
      }
      if (url === '/api/v1/auth/code/request') {
        return Promise.resolve(response(202, { onboardingToken:'synthetic-onboarding-receipt-at-least-32-characters' }))
      }
      if (url === '/api/v1/auth/code/verify') {
        return Promise.resolve(problemResponse(400, 'onboarding-consent-expired'))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('input[name="code"]').setValue('4567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.vm.$.setupState.phone).toBe('+79991234567')
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(2)
    expect(wrapper.findAll('input[type="checkbox"]').every(item => !item.element.checked)).toBe(true)
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
    expect(resolves).toBe(2)
    expect(documentReads).toBe(4)
  })

  it('keeps the phone, refreshes requirements, and obtains a fresh code when verification requirements change', async () => {
    let resolves = 0
    let requests = 0
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves += 1
        return Promise.resolve(response(200, resolves === 1
          ? { nextStep:0, requiredDocumentKinds:[] }
          : { nextStep:1, requiredDocumentKinds:[2] }))
      }
      if (url === '/api/v1/auth/code/request') {
        requests += 1
        return Promise.resolve(response(202, { onboardingToken:requests === 1 ? null : 'fresh-receipt-at-least-thirty-two-characters' }))
      }
      if (url === '/api/v1/auth/code/verify') {
        return Promise.resolve(problemResponse(409, 'authentication-requirements-changed', { code:'changed_identifier' }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('input[name="code"]').setValue('4567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('h2').text()).toBe('Подтверждение документов')
    expect(wrapper.vm.$.setupState.phone).toBe('+79991234567')
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
    expect(resolves).toBe(2)
  })

  it('returns to the retained phone when requirements restart cannot be resolved', async () => {
    let resolves = 0
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves++
        return Promise.resolve(resolves === 1
          ? response(200, { nextStep:0, requiredDocumentKinds:[] })
          : problemResponse(503, 'service-unavailable'))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      if (url === '/api/v1/auth/code/verify') {
        return Promise.resolve(problemResponse(409, 'authentication-requirements-changed', { code:'changed_identifier' }))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('input[name="code"]').setValue('4567')

    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('input[name="phone"]').element.value).toBe('+79991234567')
    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
    expect(wrapper.get('.form-error').text()).toBe('Сервис временно недоступен. Пожалуйста, повторите позже')
  })

  it('presents a legal-document protocol failure during requirements restart as service unavailability', async () => {
    let resolves = 0
    const fetch = vi.fn(url => {
      if (url === '/api/v1/legal/current/2') {
        return Promise.resolve(response(200, {
          serverNow:'2026-09-11T12:00:00Z', nextChangeAt:null, document:{ id:'bad' }
        }))
      }
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        resolves++
        return Promise.resolve(response(200, resolves === 1
          ? { nextStep:0, requiredDocumentKinds:[] }
          : { nextStep:1, requiredDocumentKinds:[2] }))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      if (url === '/api/v1/auth/code/verify') {
        return Promise.resolve(problemResponse(409, 'authentication-requirements-changed'))
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()

    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('input[name="code"]').setValue('4567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('input[name="phone"]').element.value).toBe('+79991234567')
    expect(wrapper.get('.form-error').text()).toContain('Сервис временно недоступен. Пожалуйста, повторите позже')
    expect(wrapper.get('.form-error').text()).not.toContain('неподдерживаемом формате')
  })

  it.each([
    { flow:'agreement', nextStep:1, requiredDocumentKinds:[2] },
    { flow:'registration', nextStep:2, requiredDocumentKinds:[2, 1] }
  ])('retains the $flow requirements when Core omits the required onboarding receipt', async scenario => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:scenario.nextStep, requiredDocumentKinds:scenario.requiredDocumentKinds }))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    for (const checkbox of wrapper.findAll('input[type="checkbox"]')) await checkbox.setValue(true)
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('input[name="code"]').exists()).toBe(false)
    expect(wrapper.findAll('input[type="checkbox"]').every(item => item.element.checked)).toBe(true)
    expect(wrapper.get('.form-error').text()).toContain('Сервис временно недоступен. Пожалуйста, повторите позже')
  })

  it('keeps code validation and a recoverable verification failure on the current form', async () => {
    const fetch = vi.fn(url => {
      const standard = standardResponse(url)
      if (standard) return Promise.resolve(standard)
      if (url === '/api/v1/auth/phone/resolve') {
        return Promise.resolve(response(200, { nextStep:0, requiredDocumentKinds:[] }))
      }
      if (url === '/api/v1/auth/code/request') return Promise.resolve(response(202, { onboardingToken:null }))
      if (url === '/api/v1/auth/code/verify') return Promise.resolve(problemResponse(400, 'validation-failed', {
        detail:'Повторите подтверждение.', errors:{ code:['Повторите подтверждение.'] }
      }))
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetch)
    const wrapper = mountView()
    await wrapper.get('input[name="phone"]').setValue('+79991234567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('.form-error').text()).toContain('Введите код подтверждения')
    expect(wrapper.get('input[name="code"]').attributes('aria-invalid')).toBe('true')
    expect(fetch.mock.calls.some(([url]) => url === '/api/v1/auth/code/verify')).toBe(false)

    await wrapper.get('input[name="code"]').setValue('4567')
    await wrapper.get('.auth-form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('input[name="code"]').element.value).toBe('4567')
    expect(wrapper.get('.form-error').text()).toContain('Повторите подтверждение.')
    expect(wrapper.get('input[name="code"]').attributes('aria-invalid')).toBe('true')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})
