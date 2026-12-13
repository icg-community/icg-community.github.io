const fs = require('fs');
const path = require('path');
const https = require('https');

const CHANNEL_ID = 'UCn4N-5R3p_j01f7HUYO3AMA';
const FEED_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`;
const POSTS_PATH = path.join(__dirname, '../../posts/posts.json');
const POSTS_DIR = path.join(__dirname, '../../posts');

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 10000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fetch(url) {
  return new Promise((resolve, reject) => {
    const opts = typeof url === 'string' ? new URL(url) : url;
    opts.headers = { 'User-Agent': 'Mozilla/5.0 (compatible; ICGBot/1.0)' };
    https.get(opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetch(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function fetchWithRetry(url) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await fetch(url);
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) {
        throw err;
      }
      console.log(`Fetch failed (attempt ${attempt} of ${MAX_ATTEMPTS}): ${err.message}. Retrying in ${RETRY_DELAY_MS / 1000} seconds...`);
      await sleep(RETRY_DELAY_MS);
    }
  }
}

function extractEntries(xml) {
  const entries = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  let match;
  while ((match = entryRegex.exec(xml)) !== null) {
    const block = match[1];
    const videoId = (block.match(/<yt:videoId>([^<]+)</) || [])[1];
    const title = (block.match(/<title>([^<]+)</) || [])[1];
    const published = (block.match(/<published>([^<]+)</) || [])[1];
    const description = (block.match(/<media:description>([^<]*)</) || [])[1] || '';
    if (videoId && title && published) {
      entries.push({ videoId, title, published, description });
    }
  }
  return entries;
}

function slugify(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function getFirstParagraph(description) {
  // Take just the first paragraph of the description (before any blank lines,
  // dashed separators, or channel promo text)
  const lines = description.split('\n');
  const paragraphLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^-{3,}/.test(trimmed)) break;
    paragraphLines.push(trimmed);
  }
  return paragraphLines.join(' ').trim();
}

async function main() {
  console.log('Fetching YouTube RSS feed...');
  let xml;
  try {
    xml = await fetchWithRetry(FEED_URL);
  } catch (err) {
    // YouTube sometimes refuses the feed request from GitHub's runners.
    // That is temporary, and the next scheduled run will check again,
    // so warn and finish successfully instead of failing the workflow.
    console.error(`Warning: could not fetch the YouTube feed (${err.message}). Skipping this run.`);
    return;
  }
  const entries = extractEntries(xml);
  console.log(`Found ${entries.length} videos in feed`);

  const posts = JSON.parse(fs.readFileSync(POSTS_PATH, 'utf8'));

  // Build a set of YouTube video IDs already in posts by checking markdown files
  // for youtube.com/watch links, and also match by title
  const existingTitles = new Set(posts.map(p => p.title.toLowerCase()));
  const existingVideoIds = new Set();

  // Scan existing markdown files for YouTube video IDs
  const mdFiles = fs.readdirSync(POSTS_DIR).filter(f => f.endsWith('.md'));
  for (const file of mdFiles) {
    const content = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
    const idMatches = content.matchAll(/youtube\.com\/watch\?v=([a-zA-Z0-9_-]+)/g);
    for (const m of idMatches) {
      existingVideoIds.add(m[1]);
    }
  }

  const newEntries = entries.filter(e =>
    !existingVideoIds.has(e.videoId) && !existingTitles.has(e.title.toLowerCase())
  );

  if (newEntries.length === 0) {
    console.log('No new videos found');
    return;
  }

  console.log(`Adding ${newEntries.length} new video(s)`);

  for (const entry of newEntries) {
    const date = entry.published.slice(0, 10);
    const slug = slugify(entry.title);
    const summary = getFirstParagraph(entry.description) ||
      `New video from The New Insane Comedy Group.`;
    const videoUrl = `https://www.youtube.com/watch?v=${entry.videoId}`;

    // Add to posts.json
    posts.unshift({
      slug,
      title: entry.title,
      date,
      summary,
      type: 'Video'
    });

    // Create markdown file
    const md = `# ${entry.title}\n\n${summary}\n\n[Watch the video on YouTube](${videoUrl})\n`;
    const mdPath = path.join(POSTS_DIR, `${slug}.md`);
    if (!fs.existsSync(mdPath)) {
      fs.writeFileSync(mdPath, md);
      console.log(`Created ${slug}.md`);
    }
  }

  // Sort newest first and write
  posts.sort((a, b) => new Date(b.date) - new Date(a.date));
  fs.writeFileSync(POSTS_PATH, JSON.stringify(posts, null, 2) + '\n');
  console.log(`Updated posts.json (${posts.length} total posts)`);
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
