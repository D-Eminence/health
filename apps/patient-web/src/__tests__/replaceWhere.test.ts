import { describe, expect, it } from 'vitest'
import { replaceWhere } from '../replaceWhere'

/** Each match of `pattern` as "#", unless `unless` stands right before it. */
const hash = (text: string, pattern: RegExp, unless: RegExp) =>
  replaceWhere(text, pattern, ({ input, index }) => unless.test(input.slice(0, index)) ? null : '#')

describe('replaceWhere, a replace that looks at what stands before a match', () => {
  it('replaces every match that counts, the first and the last character included', () => {
    expect(hash('12 a34 56', /\d+/g, /[a-z]$/)).toBe('# a3# #')
    expect(hash('no number', /\d+/g, /[a-z]$/)).toBe('no number')
    expect(hash('', /\d+/g, /[a-z]$/)).toBe('')
  })

  it('counts two matches that touch, the second with the first before it', () => {
    expect(hash('xx yxx', /x/g, /y$/)).toBe('## yx#')
  })

  it('looks inside a match that does not count for the next one', () => {
    expect(hash('a1-2', /\d(?:-\d)?/g, /[a-z]$/)).toBe('a1-#')
  })

  it('gives the match to what makes the replacement, and puts it in as it is', () => {
    expect(replaceWhere('a1b2', /([a-z])(\d)/g, match => `$&${match[2]}${match[1]}`)).toBe('$&1a$&2b')
  })

  it('starts at the beginning each time, and ends with a match of nothing', () => {
    const digit = /\d/g
    digit.lastIndex = 2
    expect(hash('123', digit, /[a-z]$/)).toBe('###')
    expect(replaceWhere('ab', /(?:)/g, () => '-')).toBe('ab'.replace(/(?:)/g, '-'))
  })
})
