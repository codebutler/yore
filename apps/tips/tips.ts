// The rotating "Did You Know…" tip copy. Pure data — keep this file free of
// imports so editing the tips never touches the view.

// Deterministic "tip of the day" index: everyone sees the same tip on a given
// calendar day, and it advances by one each day. Pure — takes the date and the
// tip count so it stays headless-testable. Uses the date's calendar fields (via
// UTC to avoid DST hour drift) as a stable day number, then wraps into range.
export function tipIndexForDate(date: Date, count: number): number {
  if (count <= 0) return 0;
  const dayNumber = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  );
  return ((dayNumber % count) + count) % count;
}

/** A tip of one app says which: nobody is told of what is not here. One about
 *  Yore's own home folder is for a desktop that has it. */
type Tip = string | { readonly text: string; readonly app?: string; readonly yoreHome?: boolean };

/** The tips that are true here. */
export function tipsHere(here: {
  readonly hasApp: (id: string) => boolean;
  readonly yoreHome: boolean;
}): string[] {
  return TIPS.flatMap((tip) => {
    if (typeof tip === "string") return [tip];
    if (tip.app !== undefined && !here.hasApp(tip.app)) return [];
    return tip.yoreHome && !here.yoreHome ? [] : [tip.text];
  });
}

const TIPS: readonly Tip[] = [
  "Build an app. Open Wrench, draw a button on a form, and give it something to do. Your program uses the same controls as the rest of Yore.",
  "Start with something working. Wrench’s New Project → Examples includes games, drawing tools, and a computer that guesses what you’re thinking of. Try 20Q, then explore how it works.",
  "Give your creation a home. Wrench’s Make App turns your project into an app with its own name, icon, and Start menu entry.",
  "Change a running program. In Wrench, you can edit an event handler while your app runs. The next event uses the new code, keeping the form’s current state.",
  "Build together. Choose YoreLink from Wrench’s title palette to invite someone into your project. You can edit the forms and code together, and each run your own copy.",
  "Make the desktop your canvas. Wrench projects can become wallpapers and screensavers. Try the Life and Warp examples, then make them your own.",
  "Give a tab some room. In Surf, Terminal, or Wrench, drag a tab to a pane’s edge to split the view, or onto the desktop to give it a window of its own.",
  "Follow the folder trail. Switch Filer to Column view to browse nested folders side by side. The file picker has a column view too.",
  {
    text: "Bring a whole folder. Drop a folder from your computer into Filer to copy it into Yore, including the folders and files inside it.",
    yoreHome: true,
  },
  "Unpack from the desktop. Right-click an archive and choose Extract. To inspect it first, open it in Archiver and browse its contents.",
  "Revisit an earlier draft. Right-click a saved document and choose Version History to inspect and restore earlier versions.",
  "Find what’s taking up space. Open Disk Usage and scan your Home folder. Click a segment of the circular chart to explore the folder behind it.",
  "Let the computer read. Open a document in Text and choose Speak from its title palette. Settings → Speech lets you audition voices, including classic MacinTalk voices.",
  "Write together. Open Text’s sharing panel and send someone the invite link. Keep your shared document open so you can both edit it.",
  {
    text: "Make a routine into a command. Scribe lets you write Wren scripts that control Yore’s apps. Your own commands belong in Home → Library → Scripts.",
    yoreHome: true,
  },
  {
    text: "Bring your Vim habits. Type vim in Terminal to open the real editor. It works on the same files you browse in Filer.",
    yoreHome: true,
  },
  "Find that line again. Terminal can search its scrollback. Press Ctrl+Shift+F—or Command+F on a Mac—then Enter to move through matches.",
  {
    text: "Pictures belong in terminals too. Try viu /Home/Pictures/photo.png in Terminal, using the path to one of your images.",
    yoreHome: true,
  },
  {
    text: "Your files cross into Linux. Inside the Linux app, Yore’s files live at /mnt/yore. While Linux runs, its own filesystem is available under /Linux in Filer.",
    app: "linux",
  },
  {
    text: "Run a Windows classic. Open Berrrywine’s catalog and try Notepad, SkiFree, or another classic program. You can also open compatible Windows .exe files from Filer.",
    app: "berrrywine",
  },
  {
    text: "Give a Mac app a window. Executor runs classic Macintosh programs directly on the desktop. Try the bundled MacPaint or TeachText; the Mac menu bar follows the focused Mac window.",
    app: "executor",
  },
  {
    text: "Chat across decades. mIRC in Berrrywine, Wallops in Executor, and XChat in Linux can join Buzz rooms. Connect their IRC client to irc.buzz.internal on port 6667.",
    app: "linux",
  },
  {
    text: "Try another kind of computer. Machines includes classic Macs and Linux systems for x86, ARM, and RISC-V. Each machine keeps its own disk changes between runs.",
    app: "machines",
  },
  "Browse a neighbor’s web. Surf’s sidebar lists computers publishing sites on YoreNet. You can also type a computer’s name into the address bar to visit it.",
  "Publish from your own desktop. Write a page in Spin and click Publish. Turn on serving in Settings → YoreNet → Web Site so others can visit it in Surf.",
  "Choose what neighbors can see. Settings → YoreNet → File Sharing lets you select shared folders. Those folders can be browsed and written to by peers through Neighbors.",
  "Keep a folder on two computers. Settings → Sync creates an invite for a folder. Open it on another device, and changes copy both ways while both devices are online.",
  "Leave a message for later. Chirp’s Messages sends private notes through Nostr relays, including to people who are offline. Buzz is there when you want a live conversation.",
  "Read the story behind the desktop. Beacon includes Yore’s Development Blog. Search it for an app or feature to find the story of how it was made.",
  {
    text: "Ask Butler to lend a hand. Butler can answer questions and control apps. Try asking it to open something; its settings also let you turn proactive tips on or off.",
    app: "butler",
  },
  "Give your windows some personality. Settings → Appearance offers accent colors, wobbly windows, and close effects such as Burn and Dust. Available effects depend on your platform.",
  {
    text: "Revisit the Flash web. Flash has a searchable catalog of preserved games. You can also open your own .swf files straight from Filer.",
    app: "flash",
  },
  {
    text: "Travel through map editions. Atlas’s edition menu offers road maps from 1992, 2000, and 2006. Install an edition once, then explore it offline.",
    app: "atlas",
  },
  {
    text: "Follow a word down a rabbit hole. In Omnia, double-click a word in an article to look it up in the dictionary. Once its reference disc is installed, you can explore offline.",
    app: "omnia",
  },
  {
    text: "Choose your morning routine. Put an app alias in Home → Library → Startup to open it whenever you log on. That’s how Tip of the Day starts, too.",
    yoreHome: true,
  },
];
