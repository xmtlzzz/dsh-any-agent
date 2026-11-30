import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';

/** Run a synchronous filesystem fixture with the same mock in named and default imports. */
export function withBuiltinMock(module, name, implementation, check) {
  const method = mock.method(module, name, implementation);
  try {
    syncBuiltinESMExports();
    return check();
  } finally {
    method.mock.restore();
    syncBuiltinESMExports();
  }
}
