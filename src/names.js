// Everything a log or a settings file names goes through here before it can be printed.

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g
const strip = (value) => String(value ?? 'unknown').replace(UNSAFE, ' ').trim()
const tidy = (value) => strip(value).slice(0, 100)

/** "provider/model". Some servers use the path of the model file as its id: keep only the file name. */
export function routeName(provider, model) {
  const id = strip(model)
  const isPath = /^(?:[/\\~.]|[A-Za-z]:[\\/]|file:)/.test(id) || id.includes('\\') || /\.(?:gguf|safetensors|bin)$/i.test(id)
  return `${tidy(provider)}/${tidy(isPath ? id.split(/[/\\]/).filter(Boolean).at(-1) : id)}`
}
export const shortId = (id) => String(id ?? '').replace(/^session-/, '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 8)
// Letters only, so that a key or token in this field is never printed. HTTP_500 and the like are the one exception.
export const errorCode = (code) => (typeof code === 'string' && /^(?:[A-Z][A-Z_]{1,60}|HTTP_\d{3})$/.test(code) ? code : 'UNKNOWN')
export const number = (value) => (Number.isFinite(value) ? value : undefined)
