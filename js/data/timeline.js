// Timeline entries grouped by year, newest first.
//
// Each item is one of:
//   - `kind: 'work'` — large card with img/label + description + Worked tag
//   - `kind: 'project'` — large card with img/label + description + Built tag(s)
//   - `kind: 'post'` — small card with a named SVG icon (doc / talk / star) + title + tag
//
// `tags` lets a card carry multiple chips (e.g. Built + Open Source).
// `hidden` flags items collapsed behind the "show more" toggle.

export const timelineGroups = [
  {
    year: '2024',
    items: [
      { kind: 'work', img: '/img/basic-capital.png', rounded: true, title: 'Basic Capital',
        desc: 'Software Engineer. New York, NY.',
        tags: [{ type: 'work', label: 'Worked' }] },
    ],
  },
  {
    year: '2022',
    items: [
      { kind: 'work', img: '/img/maybern.png', title: 'Maybern',
        desc: 'Staff Software Engineer. Full-stack work with TypeScript, React, and Python.',
        tags: [{ type: 'work', label: 'Worked' }] },
    ],
  },
  {
    year: '2018',
    items: [
      { kind: 'work', img: '/img/level.webp', rounded: true, title: 'Level',
        desc: 'Founding engineer. Built mobile and web apps with React Native, TypeScript, and Go on Kubernetes. Managed a small cross-functional engineering team.',
        tags: [{ type: 'work', label: 'Worked' }] },
    ],
  },
  {
    year: '2017',
    items: [
      { kind: 'project', img: '/img/retrograde.png', title: 'Retrograde',
        desc: 'Android TV app for playing retro video games.',
        tags: [{ type: 'project', label: 'Built' }, { type: 'oss', label: 'Open Source' }] },
      { kind: 'post', icon: 'talk', title: 'Retrograde · Droidcon San Francisco',
        tags: [{ type: 'post', label: 'Talk' }] },
    ],
  },
  {
    year: '2016',
    items: [
      { kind: 'post', icon: 'doc', title: 'SF & California Nov 2016 General Election Guide',
        href: 'https://medium.com/@codebutler/san-francisco-california-nov-8th-2016-general-election-guide-17ddc9c5dc',
        external: true, hidden: true,
        tags: [{ type: 'post', label: 'Wrote' }] },
      { kind: 'post', icon: 'doc', title: 'Changing Where We Live',
        href: 'https://medium.com/@codebutler/changing-where-we-live-a414aab31ee',
        external: true, hidden: true,
        tags: [{ type: 'post', label: 'Wrote' }] },
      { kind: 'post', icon: 'doc', title: 'SF June 2016 Primary Election Guide for YIMBYs',
        href: 'https://medium.com/@codebutler/san-francisco-june-7th-2016-primary-election-guide-for-yimbys-27b8de30fd74',
        external: true, hidden: true,
        tags: [{ type: 'post', label: 'Wrote' }] },
    ],
  },
  {
    year: '2013',
    items: [
      { kind: 'work', img: '/img/uber.png', title: 'Uber',
        desc: 'Senior Software Engineer. One of the first three Android engineers, helped scale the team to over 200. Worked on a small team to rebuild the Uber Rider app, scaling from 1 million to 50 million users. Built mobile payment integrations for international markets, with a focus on India.',
        tags: [{ type: 'work', label: 'Worked' }] },
      { kind: 'post', icon: 'talk', title: 'The Secret Life of SIM Cards · Defcon 21',
        tags: [{ type: 'post', label: 'Talk' }] },
      { kind: 'post', icon: 'doc', title: 'Play Store Privacy',
        tags: [{ type: 'post', label: 'Wrote' }] },
      { kind: 'post', icon: 'star', title: 'Forbes 30 Under 30',
        href: 'https://www.forbes.com/pictures/elld45eemkm/eric-butler-26/',
        tags: [{ type: 'post', label: 'Honor' }] },
    ],
  },
  {
    year: '2012',
    items: [
      { kind: 'post', icon: 'doc', title: 'NFC on Android Goes Nowhere in 2011',
        tags: [{ type: 'post', label: 'Wrote' }] },
    ],
  },
  {
    year: '2011',
    items: [
      { kind: 'work', img: '/img/alaskaair.png', title: 'Übermind', hidden: true,
        desc: 'Senior Software Engineer. Led the team developing the official Alaska Airlines Android app. Delivered on time and within budget.',
        tags: [{ type: 'work', label: 'Worked' }] },
      { kind: 'project', img: '/img/farebot.png', title: 'FareBot',
        desc: 'Android app to read contactless public transit cards via NFC. Sparked widespread discussion about transit card privacy.',
        tags: [{ type: 'project', label: 'Built' }, { type: 'oss', label: 'Open Source' }] },
    ],
  },
  {
    year: '2010',
    items: [
      { kind: 'work', img: '/img/substantial.svg', rounded: true, title: 'Substantial', hidden: true,
        desc: 'Software Developer. Worked on mobile and web projects for clients. Seattle, WA.',
        tags: [{ type: 'work', label: 'Worked' }] },
      { kind: 'project', img: '/img/sheepy.png', title: 'Firesheep',
        desc: 'Firefox extension demonstrating HTTP session hijacking. Drove industry-wide adoption of HTTPS. Forbes 30 Under 30.',
        tags: [{ type: 'project', label: 'Built' }, { type: 'oss', label: 'Open Source' }] },
    ],
  },
];
