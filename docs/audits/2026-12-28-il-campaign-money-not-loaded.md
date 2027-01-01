# Illinois's campaign money: the seven officials the name rule stops at

**All seven are taken, each to the one committee in the table below. Craig decided it on 2026-12-28.** The
run reads them from `packages/data/src/pipelines/state-campaign/reviewed.ts` (cc-523), and takes a row only
while the state's record on that committee still names the official's office, district and party, with an
election for the seat. On the files of 2026-12-30 all seven fit, and the clone holds their figures.

**Prod, loaded 2027-01-01 from the files of 2026-12-31 (cc-524): nobody is left out.** All 180 officials prod
lists for Illinois have a committee, and all seven below are taken. Two of the 180 have left, and are loaded
because prod still lists them as serving: Harry Benton (House 97, committee 35468, 4 cycles) and Dale Fowler
(Senate 59, committee 31821, 6 cycles). Jessica Dixon Heitman and Paul Jacobs hold those seats now. The ten
rows go at the first run after `state_legislators_apply` is switched on.

**Hernandez was checked first,** because the state's files never say "Lisa". The General Assembly's list of
House members gives District 2 as Elizabeth "Lisa" Hernandez
([ilga.gov/House/Members](https://www.ilga.gov/House/Members), and
[her own page](https://www.ilga.gov/House/Members/Details/3273)), read 2026-12-30.

What follows is as it stood before the verdicts. Read on 2026-12-28 for cc-517 (FIX-1563), from the state's files and the clone's
officials. Of our 178 Illinois officials, 171 have a committee the rule accepts. These seven do not, so
no figure of theirs is stored. All seven hold the seat named; the question for each is only whether the
committee is theirs.

The rule asks for office, district and party, an election for that seat, and then a name that agrees.
A first name that differs is refused, even with everything else in place.

| official | seat | why it stopped | the state's record for that seat | the committee |
|---|---|---|---|---|
| Dee Avelar (D) | House 85 | first name differs | Dagmara Avelar, won 2024 | 35761, Community For Dee |
| Omar Williams (D) | House 10 | first name differs | Jawaharial Williams, won 2024 | 35462, Friends of Jawaharial Omarr Williams |
| Lisa Hernandez (D) | House 2 | first name differs | Elizabeth Hernandez, won 2024 | 16776, Citizens for Elizabeth Hernandez |
| C.D. Davidsmeyer (R) | House 100 | first name differs | Christopher Davidsmeyer, won 2024 | 24969, Citizens for CD Davidsmeyer |
| Ram Villivalam (D) | Senate 8 | surname spelled another way | Ram Villivalim, won 2022 | 34224, Friends of Ram |
| Suzy Glowiak Hilton (D) | Senate 23 | the committee is tied to two names | Suzanne Glowiak Hilton, matched | 25613, Friends of Suzy Glowiak |
| Jason Plummer (R) | Senate 55 | the committee is tied to two names | Jason Plummer, matched | 22279, Plummer for Illinois |

What the files add to each:

- **Avelar, Williams and Davidsmeyer:** the committee's own name carries the name we hold: "Dee",
  "Omarr", "CD".
- **Hernandez:** the committee's name does not say "Lisa". The state links the same committee to an
  Elizabeth Hernandez in House 24, who won it from 2006 to 2020. Another committee, 38741, belongs to an
  Elizabeth Hernandez who won a committeeperson's seat in 2022.
- **Villivalam:** the state spells it "Villivalim" on the Senate record, and "Villivalam" on two party
  posts of a Ram, each with a committee of its own (35682 and 37142).
- **Glowiak Hilton:** the two names are Suzanne Glowiak, who won Senate 24 in 2018, and Suzanne Glowiak
  Hilton in Senate 23.
- **Plummer:** the second name is William E. Brady. From the 2010 race for governor and lieutenant
  governor, the state links Plummer's committee to Brady's record, and Brady's own (7537) to Plummer's.
  Only 22279 would be Plummer's.

The ids are the clone's; `reviewed.ts` goes by the OpenStates id, which is the same on prod.

| official | id |
|---|---|
| Dee Avelar | `2abb204e-9787-4d56-ba48-c02220fcc40b` |
| Omar Williams | `aa9c3d27-e37a-4d52-af15-0416248f1555` |
| Lisa Hernandez | `b02fef8f-d4f7-48d4-9c77-11771081964d` |
| C.D. Davidsmeyer | `da7cc687-924e-4961-aa44-b3c123312d4d` |
| Ram Villivalam | `f84b507c-295a-44d3-8943-1e41e8a8957f` |
| Suzy Glowiak Hilton | `2f91cff7-3baf-4e9b-ac8d-4f0ede075a16` |
| Jason Plummer | `4909675f-b392-40a4-848e-838e99fb5e50` |
