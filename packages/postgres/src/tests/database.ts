/* eslint @typescript-eslint/naming-convention:0, import/no-extraneous-dependencies: 0 */
import process from 'node:process';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';

let container: StartedTestContainer | undefined;

export const startDatabase = async (): Promise<{ port: number; host: string }> => {
  if (process.env['CI']) {
    const config = {
      port: process.env['POSTGRES_PORT'] ? Number.parseInt(process.env['POSTGRES_PORT'], 10) : 5432,
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      host: process.env['POSTGRES_HOST'] || 'localhost',
    };

    console.log(`Connecting to PostgreSQL from environment variables: ${JSON.stringify(config)}`);

    return config;
  }

  if (!container) {
    console.log('Starting PostgreSQL container...');
    const containerSetup = new GenericContainer('postgres:16-alpine')
      .withEnvironment({
        POSTGRES_USER: 'emigrate',
        POSTGRES_PASSWORD: 'emigrate',
        POSTGRES_DB: 'emigrate',
      })
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
      .withExposedPorts(5432)
      .withReuse();

    container = await containerSetup.start();

    console.log('PostgreSQL container started');
  }

  return { port: container.getMappedPort(5432), host: container.getHost() };
};

export const stopDatabase = async (): Promise<void> => {
  if (container) {
    console.log('Stopping PostgreSQL container...');
    await container.stop();
    console.log('PostgreSQL container stopped');
    container = undefined;
  }
};
