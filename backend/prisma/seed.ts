import { Prisma, PrismaClient } from '@prisma/client';
import { DEFAULT_CONTROLLER_PARAMS, createDefaultDataSourceConfig, createDefaultTopology } from 'shared';

const prisma = new PrismaClient();

function asJsonInput(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

async function main(): Promise<void> {
  const topology = createDefaultTopology();
  const source = createDefaultDataSourceConfig();

  await prisma.topologyLayout.deleteMany();
  await prisma.dataSource.deleteMany();
  await prisma.controlProfile.deleteMany();
  await prisma.systemConfig.deleteMany();

  await prisma.topologyLayout.create({
    data: {
      name: 'Default NRC Layout',
      buses: asJsonInput(topology.buses),
      lines: asJsonInput(topology.lines),
      viewport: asJsonInput(topology.viewport),
      isDefault: true,
    },
  });

  await prisma.dataSource.create({
    data: {
      name: source.name,
      mode: 'SIMULATION',
      enabled: true,
      endpoint: null,
      method: 'GET',
      pollingIntervalMs: source.pollingIntervalMs,
      fieldMap: asJsonInput(source.fieldMap),
      connectionState: 'IDLE',
      isDefault: true,
    },
  });

  await prisma.controlProfile.create({
    data: {
      name: 'Default Balance Controller',
      controller: 'PID',
      goal: 'BALANCE',
      active: false,
      params: asJsonInput(DEFAULT_CONTROLLER_PARAMS.pid),
      isDefault: true,
    },
  });

  await prisma.systemConfig.create({
    data: {
      name: 'Default Runtime Config',
      config: asJsonInput({
        settings: {
          weatherAuto: true,
          loadAuto: true,
        },
      }),
      isDefault: true,
    },
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
