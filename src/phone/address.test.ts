import { expect, it } from 'vitest'
import { phoneHref, phonePath } from './address.ts'

it('uses the editor addresses on the phone link, and ?at= when opened by file name', () => {
  expect(phonePath({ pathname: '/b/Last%20Train', search: '' })).toBe('/b/Last%20Train')
  expect(phonePath({ pathname: '/phone.html', search: '?at=%2Fb%2FLast%2520Train' })).toBe('/b/Last%20Train')
  expect(phonePath({ pathname: '/phone.html', search: '' })).toBe('/boards')
  expect(phonePath({ pathname: '/phone.html', search: '?at=https%3A%2F%2Fother.test' })).toBe('/boards')
  expect(phoneHref('/b/Last%20Train', { pathname: '/boards' })).toBe('/b/Last%20Train')
  expect(phonePath(new URL('http://x' + phoneHref('/b/Last%20Train', { pathname: '/phone.html' })))).toBe('/b/Last%20Train')
})
