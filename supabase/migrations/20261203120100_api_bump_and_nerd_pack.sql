-- Applied to project jkehxprjvrivlzkgkvgw on 2026-12-03 (after 20261203120000).
-- Daily API counter used by the place-search edge function, plus the Nerd pack suggestions.

create or replace function public.api_bump(p_kind text, p_n int, p_cap int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare cur int;
begin
  if p_kind not in ('lookups','routes','ocr') then raise exception 'bad kind'; end if;
  insert into public.api_usage (day) values (current_date) on conflict (day) do nothing;
  execute format('update public.api_usage set %I = %I + $1 where day = current_date returning %I', p_kind, p_kind, p_kind)
    into cur using p_n;
  return cur <= p_cap;
end $$;
revoke execute on function public.api_bump(text, int, int) from public, anon, authenticated;

-- Nerd pack: anime, games, comics and cosplay stops, each near something already on the holiday plan.
insert into public.seasonal_events (sort, name, query, category, starts, ends, confirmed, outdoor, needs_booking, blurb, tip, url, pack, near) values
 (101, 'Nintendo NY', 'Nintendo NY, 10 Rockefeller Plaza, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'Nintendo''s only US store: two floors of NYC-exclusive merch, demo stations, and a display of past consoles.', 'Right next to the Rockefeller tree and the Rink. Go before noon; the line wraps the block by early afternoon in the holidays.', 'https://www.nintendonyc.com/', 'nerd', 'Next to the Rockefeller tree'),
 (102, 'Kinokuniya Bookstore', 'Kinokuniya, 1073 6th Ave, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'Three floors of manga, art books, Japanese stationery, figures, and a café overlooking Bryant Park.', 'Directly across Sixth Avenue from the Winter Village. The upstairs café is a warm break from the market.', 'https://usa.kinokuniya.com/', 'nerd', 'Across from Bryant Park Winter Village'),
 (103, 'Midtown Comics (Times Square)', 'Midtown Comics Times Square, 200 W 40th St, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'One of the biggest comic shops in the country: new issues, back issues, manga, statues, and a huge trade paperback wall.', 'A few blocks from the Theater District, so it fits before a matinee. There is a second store by Grand Central.', 'https://www.midtowncomics.com/', 'nerd', 'Near Times Square and Broadway'),
 (104, 'Book Off', 'BOOK OFF, 49 W 45th St, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'Used Japanese bookstore: cheap manga volumes, CDs, games, and figures you will not find in Midtown Comics.', 'Two blocks from Bryant Park. Prices are a fraction of Kinokuniya for secondhand manga.', 'https://bookoffusa.com/', 'nerd', 'Two blocks from Bryant Park'),
 (105, 'Forbidden Planet', 'Forbidden Planet NYC, 832 Broadway, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'The downtown comics, toys and collectibles institution, next door to the Strand.', 'Right by the Union Square Holiday Market (which closes Christmas Eve), so pair the two.', 'https://fpnyc.com/', 'nerd', 'Beside the Union Square Holiday Market'),
 (106, 'Toy Tokyo', 'Toy Tokyo, 91 2nd Ave, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'Tiny East Village shop packed floor to ceiling with vintage and designer toys, kaiju, and Japanese figures.', 'A ten-minute walk east from Union Square. The rarer figures are behind the counter, so ask.', 'https://toytokyo.com/', 'nerd', 'East Village, near Union Square'),
 (107, 'Bandai Namco Cross Store', 'Bandai Namco Cross Store, Japan Village, 52 35th St, Brooklyn', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'The first US Bandai Namco store: Gashapon, Tamashii Nations, One Piece card game, Tamagotchi and Pac-Man shops under one roof, inside Japan Village at Industry City.', 'Make a half day of it: Japan Village food hall and Sunrise Mart are in the same building. Pairs with Dyker Heights after dark (15 min by car).', 'https://www.bandainamcocrossstore.com/', 'nerd', 'Industry City, Brooklyn; near Dyker Heights'),
 (108, 'Barcade (Chelsea)', 'Barcade, 148 W 24th St, New York', 'restaurant', '2026-12-18', '2027-01-03', true, false, false,
  'Classic arcade cabinets, pinball, and a long craft beer list. 21+.', 'Two blocks from the High Line and Chelsea Market. Quarters only for the cabinets; the change machine is by the door.', 'https://barcade.com/', 'nerd', 'Near the High Line and Chelsea Market'),
 (109, 'Museum of the Moving Image', 'Museum of the Moving Image, 36-01 35th Ave, Astoria', 'attraction', '2026-12-18', '2027-01-03', true, false, true,
  'Film, TV and video game museum in Astoria with a playable arcade gallery and an ongoing anime screening program.', 'Twenty-five minutes from Flushing on the 7 then N/W. Good for a lighter day; check the December screenings a few weeks out.', 'https://movingimage.org/', 'nerd', 'Astoria, Queens; an easy hop from Flushing'),
 (110, 'Karaoke in Koreatown', 'Karaoke Duet 35, 53 W 35th St, New York', 'restaurant', '2026-12-18', '2027-01-03', true, false, true,
  'Private karaoke rooms on West 32nd–35th that fit six, with anime and J-pop catalogs, open late.', 'Book a room ahead for a weekend night. Macy''s Herald Square windows are a block away.', null, 'nerd', 'Koreatown, by Macy''s Herald Square'),
 (111, 'The Uncommons', 'The Uncommons, 230 Thompson St, New York', 'restaurant', '2026-12-18', '2027-01-03', true, false, false,
  'Board game café with hundreds of games to play at the table; good for a cold evening.', 'Greenwich Village, walkable from Union Square and Washington Square Park. Weekend evenings fill up; go early or reserve a table.', 'https://www.uncommonsnyc.com/', 'nerd', 'Greenwich Village, near Washington Square'),
 (112, 'Mood Fabrics (Garment District)', 'Mood Fabrics, 225 W 37th St, New York', 'shopping', '2026-12-18', '2027-01-03', true, false, false,
  'The Garment District fabric mecca; Spandex House and the trim shops on 37th–39th are the same block for cosplay supplies.', 'Closed Sundays. The 7 train at Times Square is a four-minute walk, so it is an easy last stop on the way home.', 'https://www.moodfabrics.com/', 'nerd', 'Garment District, by the 7 at Times Square');
