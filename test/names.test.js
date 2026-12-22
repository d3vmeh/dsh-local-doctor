import { describe, expect, it } from 'vitest'
import { routeName } from '../src/names.js'

describe('routeName', () => {
  it.each([
    ['deepseek/deepseek-v3.2', 'p/deepseek/deepseek-v3.2'],
    ['/home/me/x.gguf', 'p/x.gguf'],
    ['C:\\Users\\me\\x.gguf', 'p/x.gguf'],
    ['home/me/models/x.gguf', 'p/x.gguf'],
    [`/home/${'secretdir/'.repeat(20)}x.gguf`, 'p/x.gguf'],
    ['~/m/llama', 'p/llama'],
    [undefined, 'p/unknown'],
  ])('%s', (model, name) => expect(routeName('p', model)).toBe(name))
})
