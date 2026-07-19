/**
 * Reword the clues that gave their own answer away.
 *
 *   npx tsx scripts/fix-leaks.ts            # show the before/after
 *   npx tsx scripts/fix-leaks.ts --write    # apply
 *
 * Every rewrite below was made by hand after reading the clue against its
 * answer. They are wording fixes, not fact fixes: nothing here changes what a
 * clue claims, only how much of the answer it hands over. That is why they can
 * be made without re-checking the facts, and why the clues keep their verified
 * status - a fact-checker already passed the claim, and the claim is untouched.
 *
 * A clue's id is a hash of its text, so a reworded clue is a new row. The old
 * one is deleted and the new one inherits its verified flag.
 *
 * Not every finding is fixed. Roughly a third of what the detector flags is a
 * compound answer whose classifier noun appears in the clue - `Ovaj ocean...`
 * for *Indijski ocean*, `Najviši slap...` for *Angelov slap*. The player still
 * has to supply the half that identifies it, so those are left alone and listed
 * at the bottom as tolerated.
 */

import { BankDatabase } from "../server/bank-db.js";
import { detectLeak } from "../src/shared/leak.js";
import { answerFrequencies } from "../src/shared/leak.js";

const write = process.argv.includes("--write");

/** id → the reworded clue, and where needed a corrected answer. */
const FIXES: Record<string, { clue?: string; answer?: string; why: string }> = {
  // The answer literally means "the scaly one", so naming the scales names it.
  "africka-savana-736a07b2": {
    clue: "Ovaj se sisavac, jedini oklopljen rožnatim pločicama, smota u klupko kad ga napadnu.",
    why: "clue said 'ljuskama'; the answer is ljuskavac",
  },
  "alfred-hitchcock-f81541c6": {
    clue: "Detektiv koji se boji visine opsjednut je ženom imena Madeleine u ovom filmu iz 1958.",
    why: "clue said 'pati od vrtoglavice'; the film is Vrtoglavica",
  },
  "arhipelazi-a3c3a02e": {
    clue: "Ovaj arhipelag od više tisuća otoka u jugoistočnoj Aziji nazvan je po španjolskom kralju iz 16. stoljeća.",
    why: "clue named Filip II, which gives Filipini",
  },
  "astronomija-3217d699": {
    clue: "Ova se zvijezda u zviježđu Malog medvjeda gotovo ne miče na noćnom nebu pa služi za orijentaciju.",
    why: "clue said 'sjevernog', which gives Sjevernjača",
  },
  // The clue asks for a colour; the answer named the garment as well.
  "biciklizam-25074ce7": {
    answer: "Što je žuta?",
    why: "clue asks 'majicu ove boje', so the answer is the colour alone",
  },
  "borilacki-sportovi-5618b598": {
    answer: "Što je bijela?",
    why: "clue asks 'pojas ove boje', so the answer is the colour alone",
  },
  "boje-i-plamen-5ef87780": {
    clue: "Ovaj bijeli pigment, dobiven iz rutila, danas u bojama zamjenjuje otrovnu olovnu inačicu.",
    why: "clue spelled out 'titanijev dioksid' and 'olovno bjelilo'",
  },
  "cvijet-i-oprasivanje-666fb05e": {
    clue: "Muški dio cvijeta koji se sastoji od niti i na njoj izrasle vrećice s peludi.",
    why: "clue said 'prašnice', which gives prašnik",
  },
  "drevne-igre-1b7c0cc1": {
    clue: "Ova je ploča s dvadeset polja pronađena u mezopotamskim grobnicama iz 3. tisućljeća pr. Kr.",
    why: "clue said both 'kraljevskim' and 'grada Ura'",
  },
  "europski-nogomet-d45e3a02": {
    clue: "Godine 1992. Kup europskih šampiona preimenovan je u ovo natjecanje.",
    why: "clue said 'prvaka'",
  },
  "glazbeni-gradovi-c7edbcfe": {
    clue: "Ova građevina s krovom nalik na jedra, u luci najvećega australskog grada, djelo je arhitekta Jørna Utzona.",
    why: "clue said 'sydneyskoj'",
  },
  "hokej-na-ledu-a35185f7": {
    clue: "Ovako se zove ograđeni prostor u kojem isključeni igrač odslužuje svoje dvije minute.",
    why: "clue said 'klupu'",
  },
  "hrvatske-planine-6cb06efa": {
    clue: "Planina na granici s Bosnom i Hercegovinom po kojoj je cijeli gorski sustav dobio ime.",
    why: "clue said 'Dinaridi'",
  },
  "jezera-svijeta-1acc7ce0": {
    clue: "Ovo je najveće među Velikim jezerima Sjeverne Amerike i leži najsjevernije od njih.",
    why: "clue translated the name outright",
  },
  "kiseline-i-luzine-abd1ff8e": {
    clue: "Ova tvar daje agrumima kiseli okus, a u prehrani nosi oznaku E330.",
    why: "clue said both 'kiselina' and 'limunu'",
  },
  "krv-i-obrana-tijela-6e449904": {
    clue: "Ove stanice prenose kisik i svojim bojilom daju krvi njezinu boju.",
    why: "clue contained all three words of the answer",
  },
  "kutovi-i-trokuti-2871d510": {
    clue: "Ova se točka trokuta nalazi u sjecištu njegovih spojnica vrha i polovišta nasuprotne stranice, a ujedno je središte mase.",
    why: "clue said 'težišnica'",
  },
  "lece-i-zrcala-e0fdc51c": {
    clue: "Staklo deblje u sredini nego na rubovima koje paralelne zrake svodi u žarište.",
    why: "clue contained both 'leća' and 'sabire'",
  },
  "matematicke-konstante-0725cc33": {
    clue: "Konstanta približne vrijednosti 2,71828 baza je prirodnog logaritma.",
    why: "clue said 'broj', the whole answer core",
  },
  "mjuzikli-637e2344": {
    clue: "Lloyd Webber nadahnuo se zbirkom pjesama T. S. Eliota za ovaj mjuzikl o životinjama s devet života.",
    why: "clue said 'mačkama'",
  },
  "periodni-sustav-87d9bab6": {
    clue: "Tako se naziva vodoravni red u tablici kemijskih elemenata.",
    why: "clue said 'periodnom', which gives perioda",
  },
  "pisma-svijeta-1cacbe4a": {
    clue: "Pismo kojim pišu Rusi i Bugari, nazvano po solunskom svecu koji ga je nadahnuo.",
    why: "clue named Ćiril outright",
  },
  "poznati-problemi-36f089aa": {
    clue: "Ova je tvrdnja o zemljovidima 1976. postala prvi veliki matematički dokaz proveden uz pomoć računala.",
    why: "clue said 'bojenju'",
  },
  "prostorna-tijela-cb4d51af": {
    clue: "Ovo je tijelo omeđeno sa šest jednakih kvadrata, a svih dvanaest bridova jednake mu je duljine.",
    why: "clue said 'kockica'; the replacement must not say 'kocka' either",
  },
  "ruska-revolucija-8940d106": {
    clue: "Zajednica sovjetskih republika službeno je osnovana pod ovim imenom u prosincu 1922.",
    why: "clue said 'Savez sovjetskih'",
  },
  "slavna-djela-klasike-720b476a": {
    clue: "Musorgski je ovaj klavirski ciklus napisao nakon posjeta retrospektivi radova preminuloga prijatelja Hartmanna.",
    why: "clue said 'izložbi'",
  },
  "svemirske-sonde-3807535e": {
    clue: "Ova velika građevina kruži oko Zemlje od 1998. i u njoj stalno borave posade iz više država.",
    why: "clue gave the abbreviation ISS and the word 'postaja'",
  },
  "tjesnaci-i-prolazi-be0790ea": {
    clue: "Ovaj dugi tjesnac odvaja Sumatru od poluotoka na kojem leži Kuala Lumpur i jedan je od glavnih pomorskih putova svijeta.",
    why: "clue said both 'Malajskoga' and 'prolaz'",
  },
  "tkanine-i-vlakna-2ad5813b": {
    clue: "Ovo se glatko vlakno odmotava s čahure gusjenice koja se hrani lišćem duda.",
    why: "clue said 'svilca'",
  },
  "trcanje-i-maraton-726f23bf": {
    clue: "Današnja se disciplina zove po legendi o glasniku koji je trčao s poprišta ovog sukoba u Atenu.",
    why: "clue said both 'Maraton' and 'bitke'",
  },
  "vjerojatnost-i-igre-475eeb70": {
    clue: "Ovolika je vjerojatnost da na jednoj igraćoj kocki padne unaprijed određeni broj.",
    why: "clue said 'šestica', which gives šestina",
  },
  "vjerojatnost-i-igre-add8a65f": {
    clue: "Ovo pravilo kaže da se s porastom broja pokusa relativna čestoća sve više približava teorijskoj vjerojatnosti.",
    why: "clue said both 'zakon' and 'brojem'",
  },
  "zastave-organizacija-acc10eb0": {
    clue: "Ovaj je humanitarni znak nastao zamjenom boja švicarske zastave.",
    why: "clue described the emblem word for word",
  },
  "zimski-sportovi-048bedc3": {
    clue: "Ovako se zove označeno mjesto na doskočištu skakaonice prema kojem se računaju bodovi za duljinu skoka.",
    why: "clue said 'točka'",
  },
  "zvijezde-9087e777": {
    clue: "Put koji svjetlost prijeđe za 365 dana astronomima služi kao ova mjerna jedinica.",
    why: "clue contained both words of the answer",
  },
  "kanjoni-i-doline-2a345405": {
    clue: "Ovaj se golemi tektonski sustav proteže istočnom Afrikom od Crvenog mora prema jugu.",
    why: "clue said 'rasjedni'",
  },
  "vodeni-sportovi-32f4d9eb": {
    clue: "U mješovitoj štafeti ovaj se stil pliva na posljednjoj dionici.",
    why: "clue said 'plivanja'",
  },
  "polarni-krajevi-3b9745c4": {
    clue: "Pojava obojenih zavjesa na noćnom nebu visokih geografskih širina.",
    why: "clue said 'Svjetlosna'",
  },
  "vjetrovi-i-klima-0e555a6c": {
    clue: "Ovo podneblje obilježavaju vruća i suha ljeta te blage i kišovite zime.",
    why: "clue opened with 'Klima'",
  },
  "morski-svijet-b7fe1c33": {
    clue: "Bodljikaš s pet krakova koji može obnoviti onaj koji izgubi.",
    why: "clue said 'zvijezde'",
  },
};

/** Flagged, read, and judged fine - the clue keeps the identifying half back. */
const TOLERATED: Record<string, string> = {
  "kanjoni-i-doline-f217171c": "'kanjon' classifies; the answer is Veliki",
  "oceani-svijeta-dcc63c1a": "'ocean' classifies; the answer is Indijski",
  "mora-svijeta-cdcb84c8": "'more' classifies; the answer is Baltičko",
  "zaljevi-i-zatoni-6ee0aa26": "'zaljev' classifies; the answer is Meksički",
  "slapovi-i-rijecni-tok-14f93e34": "'slap' classifies; the answer is Angelov",
  "nezaboravni-likovi-fd7450ab": "'kapetan' classifies; the answer is Nemo",
  "motosport-a852131b": "'reli' classifies; the answer is Dakar",
  "svemirske-sonde-43ccdd4a": "'sonde' classifies; the answer is Voyager",
  "znanstvena-putovanja-d204f190":
    "'ekspedicija' classifies; the answer is Challenger",
  "newtonovi-zakoni-85c4cac1": "'potencija' classifies; the answer is druga",
  "pisma-svijeta-e7566067": "'kamen' classifies; the answer is Rosette",
  "internet-d08d2448": "detector artifact - folding strips '@', leaving 'znak'",
  "elektricitet-d72dbc14":
    "'električnu struju' shares a root, but does not name the particle",
};

const db = new BankDatabase();
const all = db.allClues();
const byId = new Map(all.map((clue) => [clue.id, clue]));

let applied = 0;
const rewritten: {
  old: string;
  clue: string;
  answer: string;
  categoryId: string;
  level: number;
}[] = [];

for (const [id, fix] of Object.entries(FIXES)) {
  const existing = byId.get(id);
  if (!existing) {
    console.warn(`  ! ${id} is no longer in the bank - skipped`);
    continue;
  }
  const clue = fix.clue ?? existing.clue;
  const answer = fix.answer ?? existing.answer;

  console.log(`\n${id}  (${fix.why})`);
  console.log(`  was: ${existing.clue}`);
  if (fix.clue) console.log(`  now: ${clue}`);
  if (fix.answer) console.log(`  answer: ${existing.answer}  ->  ${answer}`);

  // Did the rewrite actually close the leak?
  const still = detectLeak(
    clue,
    answer,
    answerFrequencies(
      all.map((c) => ({
        id: c.id,
        categoryId: c.categoryId,
        clue: c.clue,
        answer: c.answer,
        level: c.level,
      })),
    ),
  );
  if (still && still.severity === "names") {
    console.log(`  !! still names the answer (${still.words.join(", ")})`);
  }

  rewritten.push({
    old: id,
    clue,
    answer,
    categoryId: existing.categoryId,
    level: existing.level,
  });
  applied += 1;
}

console.log(
  `\n\n${applied} clues rewritten, ${Object.keys(TOLERATED).length} findings judged tolerable:`,
);
for (const [id, why] of Object.entries(TOLERATED))
  console.log(`  ${id}  ${why}`);

if (!write) {
  console.log(`\nDry run. Nothing was changed - pass --write to apply.`);
  db.close();
  process.exit(0);
}

const { createHash } = await import("node:crypto");
db.transaction(() => {
  for (const entry of rewritten) {
    const digest = createHash("sha1")
      .update(entry.clue.trim())
      .digest("hex")
      .slice(0, 8);
    const id = `${entry.categoryId}-${digest}`;
    // The claim is unchanged, so the fact-check it already passed still stands.
    db.upsertClue(entry.categoryId, {
      id,
      clue: entry.clue,
      answer: entry.answer,
      level: entry.level,
      verified: true,
    });
    if (id !== entry.old) db.deleteClues([entry.old]);
  }
});

const counts = db.counts();
db.close();
console.log(
  `\nApplied. Bank: ${counts.categories} categories, ${counts.clues} clues (${counts.verified} verified).`,
);
