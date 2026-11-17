import dataSource from '../database/data-source';
import { User } from '../users/entities/user.entity';

async function main() {
  const [, , emailInput, value] = process.argv;
  const email = emailInput?.trim().toLowerCase();
  if (
    !email ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !['true', 'false'].includes(value)
  ) {
    throw new Error('Usage: npm run admin:set -- user@example.com true|false');
  }

  await dataSource.initialize();
  try {
    const repository = dataSource.getRepository(User);
    const user = await repository.findOneBy({ email });
    if (!user) throw new Error(`Active user not found: ${email}`);
    user.isPlatformAdmin = value === 'true';
    await repository.save(user);
    console.log(
      `${email}: platform admin ${
        user.isPlatformAdmin ? 'enabled' : 'disabled'
      }`,
    );
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
