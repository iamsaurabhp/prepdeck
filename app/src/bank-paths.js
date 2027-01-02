// Shared by the offline build, local server and Worker. Only these relative
// paths can leave the static bank. Grading keys and access indexes stay internal.
const testPath = /^(?<key>questions|solutions)\/(?<courseId>[a-z0-9-]+)\/\d{2,}\.json$/
export const diagram = /^images\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/

export function parseTestFile(path) {
  return typeof path === 'string' ? testPath.exec(path)?.groups ?? null : null
}

export function bankFile(path) {
  return typeof path === 'string' && (path === 'catalog.json' || testPath.test(path) || diagram.test(path))
}

// Uploaded images are separately authorized API resources.
export const upload = /^\/api\/images\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
