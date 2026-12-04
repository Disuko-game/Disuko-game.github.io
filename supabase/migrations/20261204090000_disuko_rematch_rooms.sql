-- Seated players may restart a finished room in place for a rematch.
drop policy if exists "disuko room members update allowed rooms" on public.disuko_rooms;

create policy "disuko room members update allowed rooms"
on public.disuko_rooms for update
to authenticated
using (
  disuko_private.is_room_member(disuko_rooms.id, (select auth.uid()))
  and (
    (status = 'lobby' and (
      host_profile_id = (select auth.uid())
      or disuko_private.is_room_full(disuko_rooms.id)
    ))
    or (status = 'playing' and turn_profile_id = (select auth.uid()))
    or status = 'finished'
  )
)
with check (
  disuko_private.is_room_member(disuko_rooms.id, (select auth.uid()))
);
