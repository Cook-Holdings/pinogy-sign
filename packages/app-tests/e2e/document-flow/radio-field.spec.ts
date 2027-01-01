import { prisma } from '@documenso/prisma';
import { seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';
import { FieldType } from '@prisma/client';

const OPTIONS = ['First', 'Second', 'Third'];

type SeedRadioOptions = { required: boolean; height: number; options?: string[] };

const SIGN_ROUTE = '**/api/trpc/field.signFieldWithToken*';

const seedRadioField = async ({ required, height, options = OPTIONS }: SeedRadioOptions) => {
  const { user, team } = await seedUser();

  const { recipients } = await seedPendingDocumentWithFullFields({
    owner: user,
    teamId: team.id,
    recipients: ['radio-signer@test.documenso.com'],
    fields: [FieldType.RADIO],
  });

  const [recipient] = recipients;
  const [field] = recipient.fields;

  await prisma.field.update({
    where: { id: field.id },
    data: {
      customText: '',
      height,
      fieldMeta: {
        type: 'radio',
        required,
        readOnly: false,
        values: options.map((value, index) => ({ id: index + 1, checked: false, value })),
      },
    },
  });

  const findAnswer = async () => {
    const { inserted, customText } = await prisma.field.findFirstOrThrow({ where: { id: field.id } });

    return inserted ? customText : null;
  };

  return { signUrl: `/sign/${recipient.token}`, findAnswer, field };
};

test('[RADIO_FIELD]: one tap changes a required answer', async ({ page }) => {
  const { signUrl, findAnswer } = await seedRadioField({ required: true, height: 5 });

  await page.goto(signUrl);

  // Tap the caption, not the circle: the whole row is the target.
  await page.getByText('First', { exact: true }).click();
  await expect.poll(findAnswer).toBe('First');
  await expect(page.getByRole('radio', { name: 'First' })).toBeChecked();
  await page.waitForLoadState('networkidle');

  await page.getByText('Third', { exact: true }).click();
  await expect.poll(findAnswer).toBe('Third');
  await expect(page.getByRole('radio', { name: 'Third' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'First' })).not.toBeChecked();
});

test('[RADIO_FIELD]: tapping an optional answer again clears it', async ({ page }) => {
  const { signUrl, findAnswer } = await seedRadioField({ required: false, height: 5 });

  await page.goto(signUrl);

  await page.getByRole('radio', { name: 'Second' }).click();
  await expect.poll(findAnswer).toBe('Second');
  await page.waitForLoadState('networkidle');

  await page.getByRole('radio', { name: 'Second' }).click();
  await expect.poll(findAnswer).toBe(null);
  await expect(page.getByRole('radio', { name: 'Second' })).not.toBeChecked();
});

test('[RADIO_FIELD]: rows fill the field and never shrink below a tappable size', async ({ page }) => {
  for (const { height, minimum } of [
    { height: 1, minimum: 24 },
    { height: 20, minimum: 44 },
  ]) {
    const { signUrl } = await seedRadioField({ required: true, height });

    await page.goto(signUrl);

    const row = page.locator('label', { hasText: 'First' });

    await expect.poll(async () => (await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(minimum);
  }
});

test('[RADIO_FIELD]: the old answer stands until the new one is saved', async ({ page }) => {
  const { signUrl, findAnswer } = await seedRadioField({ required: false, height: 5 });

  await page.goto(signUrl);

  await page.getByRole('radio', { name: 'First' }).click();
  await expect.poll(findAnswer).toBe('First');
  await page.waitForLoadState('networkidle');

  await page.route(SIGN_ROUTE, async (route) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });

    await route.continue();
  });

  await page.getByRole('radio', { name: 'Third' }).click();

  // Never blank on the way: completing now must not sign the document without an answer.
  await page.waitForTimeout(700);
  expect(await findAnswer()).toBe('First');
  await expect(page.getByRole('radio', { name: 'First' })).toBeChecked();

  await expect.poll(findAnswer).toBe('Third');
  await expect(page.getByRole('radio', { name: 'Third' })).toBeChecked();
});

test('[RADIO_FIELD]: a failed save shows what the server holds and can be retried', async ({ page }) => {
  const { signUrl, findAnswer } = await seedRadioField({ required: true, height: 5 });

  await page.goto(signUrl);
  await page.route(SIGN_ROUTE, async (route) => await route.abort());

  await page.getByRole('radio', { name: 'First' }).click();
  await expect(page.getByText('An error occurred while signing the document.').first()).toBeVisible();
  await expect(page.getByRole('radio', { name: 'First' })).not.toBeChecked();

  await page.unroute(SIGN_ROUTE);
  await page.getByRole('radio', { name: 'First' }).click();
  await expect.poll(findAnswer).toBe('First');

  await page.waitForLoadState('networkidle');
  await page.route(SIGN_ROUTE, async (route) => await route.abort());

  await page.getByRole('radio', { name: 'Second' }).click();
  await expect(page.getByRole('radio', { name: 'First' })).toBeChecked();
  expect(await findAnswer()).toBe('First');
});

test('[RADIO_FIELD]: a second question can be answered while the first is saving', async ({ page }) => {
  const { signUrl, findAnswer, field } = await seedRadioField({ required: true, height: 5 });

  const { id: _id, secondaryId: _secondaryId, fieldMeta: _fieldMeta, ...data } = field;

  const otherField = await prisma.field.create({
    data: {
      ...data,
      customText: '',
      height: 5,
      positionY: 40,
      fieldMeta: {
        type: 'radio',
        required: true,
        readOnly: false,
        values: ['Yes', 'No'].map((value, index) => ({ id: index + 1, checked: false, value })),
      },
    },
  });

  await page.goto(signUrl);

  await page.route('**/*', async (route) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });

    await route.continue();
  });

  await page.getByRole('radio', { name: 'First' }).click();
  await page.waitForTimeout(500);
  await page.getByRole('radio', { name: 'No' }).click();

  await expect.poll(findAnswer).toBe('First');
  await expect
    .poll(async () => (await prisma.field.findFirstOrThrow({ where: { id: otherField.id } })).customText)
    .toBe('No');
});

test('[RADIO_FIELD]: options without a caption keep their spacing', async ({ page }) => {
  const { signUrl } = await seedRadioField({ required: true, height: 20, options: ['', '', ''] });

  await page.goto(signUrl);

  const circles = page.getByRole('radio');

  await expect(circles).toHaveCount(3);

  const boxes = await Promise.all([0, 2].map(async (index) => await circles.nth(index).boundingBox()));

  // The signed PDF draws these at a fixed pitch over captions printed on the page.
  expect((boxes[1]?.y ?? 0) - (boxes[0]?.y ?? 0)).toBeCloseTo(32, 0);
});
