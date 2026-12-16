// Run-contract fake (issue #1090): see register.mjs. With `BSI_FAKE_EXTENSION_REFUSES=1`, a build
// whose beforeAction hook refuses the run - the way an extension stops one (#1150).
export * from '../../../extensions/index.js?bsi-real';
import { extensions as real } from '../../../extensions/index.js?bsi-real';

const refuses = process.env.BSI_FAKE_EXTENSION_REFUSES === '1';

export const extensions = refuses
    ? {
          ...real,
          hooks: {
              ...real.hooks,
              beforeAction: () => {
                  throw Object.assign(new Error('this run may not proceed: fake refusal'), {
                      expected: true,
                  });
              },
          },
      }
    : real;
