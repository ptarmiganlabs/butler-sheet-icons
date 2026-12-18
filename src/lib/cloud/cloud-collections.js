import { table } from 'table';
import { logger, setLoggingLevel, bsiExecutablePath, isSea } from '../../globals.js';
import { redactOptions } from '../util/redact-secrets.js';
import QlikSaas from './cloud-repo.js';
import { qscloudTestConnection } from './cloud-test-connection.js';
import { listCollections } from './cloud-apps.js';
import { logError } from '../util/log-error.js';
import { tableCell } from '../util/table-cell.js';

/**
 * Lists all available collections in the Qlik Sense Cloud tenant.
 *
 * @param {object} options - Configuration options for listing collections.
 * @param {string} options.tenanturl - URL or host of Qlik Sense cloud tenant.
 * @param {string} options.apikey - API key used to access the Sense APIs.
 * @param {string} options.outputformat - Output format, either 'table' or 'json'.
 * @param {string} [options.loglevel] - Optional log level.
 *
 * @returns {Promise<boolean>} Resolves to `true` if collections are successfully listed, `false` otherwise.
 *
 * @throws {Error} Throws an error if there is an issue during the listing process.
 */
export const qscloudListCollections = async (options) => {
    try {
        setLoggingLevel(options.loglevel);

        logger.verbose('Starting listing of available collections');
        logger.verbose(`Running as standalone app: ${isSea}`);
        logger.debug(`BSI executable path: ${bsiExecutablePath}`);
        logger.debug(`Options: ${JSON.stringify(redactOptions(options), null, 2)}`);

        const cloudConfig = {
            url: options.tenanturl,
            token: options.apikey,
            // version: X, // optional. default is: 1
        };

        let saasInstance;
        try {
            saasInstance = new QlikSaas(cloudConfig);
        } catch (err) {
            logError('LIST COLLECTIONS 1', err);

            return false;
        }

        // Test connection to QS Cloud by getting info about the user associated with the API key
        try {
            const res = await qscloudTestConnection(options, saasInstance);
            logger.verbose(
                `Connection to tenant ${options.tenanturl} successful: ${JSON.stringify(res)}`
            );
        } catch (err) {
            logError('LIST COLLECTIONS 1', err);
            // Both halves required: this line used to sit in a branch that a real Error never
            // reached, so it never printed. Now that it does, a status without a statusText
            // would render as 401="undefined".
            if (err?.status && err?.statusText) {
                logger.error(`LIST COLLECTIONS 1 (error code): ${err.status}="${err.statusText}"`);
            }

            return false;
        }

        // Get all available collections
        let allCollections;
        try {
            allCollections = await listCollections(saasInstance);
        } catch (err) {
            logError('LIST COLLECTIONS 2', err);
            return false;
        }

        if (options.outputformat === 'table') {
            const tableConfig = {
                header: {
                    alignment: 'center',
                    content: `Butler Sheet Icons\nAvailable collections in tenant ${options.tenanturl}`,
                },
                columns: {
                    1: { width: 30, wrapWord: true },
                },
            };

            const collectionsTable = [];

            // Column headers
            collectionsTable.push([
                'Name',
                'Description',
                'ID',
                'Type',
                'Item count',
                'Created at',
                'Updated at',
            ]);

            allCollections.forEach((collection) => {
                const row = [
                    collection.name,
                    collection.description === undefined ? '' : collection.description,
                    collection.id,
                    collection.type,
                    collection.itemCount,
                    collection.createdAt,
                    collection.updatedAt,
                ];
                collectionsTable.push(row.map(tableCell));
            });

            logger.info(`Collections:\n${table(collectionsTable, tableConfig)}`);
        } else if (options.outputformat === 'json') {
            logger.info(`Collections:\n${JSON.stringify(allCollections, null, 2)}`);
        }

        return true;
    } catch (err) {
        logError('LIST COLLECTIONS 3', err);

        return false;
    }
};
