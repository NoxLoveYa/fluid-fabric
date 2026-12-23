import { expect, it } from 'vitest';
import { decodeLink, encodeLink } from '../../../src/app/share';
import { defaultSettings } from '../../../src/contracts/settings';

/** Made before the style settings existed: a blue net in front of a grid. */
const OLD_LINK = '#s=1.q1ZKS0wqykzWS87PyS9SslJSNjIyMTEzU9JRSkpMzk4vyi_NS9HLzU9JVbJSSi_KTFGqBQA';

it('opens a link from before the styles in the realistic one', async () => {
  const patch = await decodeLink(OLD_LINK);
  expect(patch).toEqual({ 'fabric.color': '#224466', 'background.mode': 'grid' });
  expect({ ...defaultSettings(), ...(patch as object) }).toMatchObject({ 'style.mode': 'realistic', 'fabric.color': '#224466' });
});

it('brings a drawn look through a link', async () => {
  const look = { ...defaultSettings(), 'style.mode': 'toon', 'style.bands': 4, 'style.outlineColor': '#102030', 'background.mode': 'speedLines' } as const;
  expect({ ...defaultSettings(), ...(await decodeLink(await encodeLink(look)) as object) }).toEqual(look);
});
