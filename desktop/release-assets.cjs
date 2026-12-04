const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { load, dump } = require('js-yaml')
const { version } = require('./package.json')

const [source, output] = process.argv.slice(2)
if (!source || !output)
  throw new Error(
    'Pass the downloaded artifacts directory and release output directory.',
  )
fs.mkdirSync(output, { recursive: true })

function collect(target, manifest, extension) {
  const directory = path.join(source, `Torchbearer-${target}`)
  const metadata = load(fs.readFileSync(path.join(directory, manifest), 'utf8'))
  if (
    metadata.version !== version ||
    !metadata.files.some((file) => file.url.endsWith(extension))
  ) {
    throw new Error(`Invalid ${target} update metadata`)
  }
  for (const file of metadata.files) {
    if (file.url !== path.basename(file.url))
      throw new Error(`Unexpected asset path ${file.url}`)
    const bytes = fs.readFileSync(path.join(directory, file.url))
    if (createHash('sha512').update(bytes).digest('base64') !== file.sha512) {
      throw new Error(`Invalid checksum for ${file.url}`)
    }
  }
  for (const file of fs.readdirSync(directory)) {
    if (/\.(exe|dmg|zip|blockmap)$/.test(file))
      fs.copyFileSync(path.join(directory, file), path.join(output, file))
  }
  return metadata
}

const windows = collect('windows-x64', 'latest.yml', '.exe')
const intel = collect('macos-x64', 'latest-mac.yml', '.zip')
const arm = collect('macos-arm64', 'latest-mac.yml', '.zip')
for (const [metadata, arch] of [
  [intel, 'x64'],
  [arm, 'arm64'],
]) {
  if (!metadata.files.some(({ url }) => url.endsWith(`-${arch}.zip`)))
    throw new Error(`Missing Mac ${arch} ZIP`)
}
fs.writeFileSync(path.join(output, 'latest.yml'), dump(windows))
fs.writeFileSync(
  path.join(output, 'latest-mac.yml'),
  dump({ ...intel, files: [...intel.files, ...arm.files] }),
)
