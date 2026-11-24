import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog';
import { getPlayer, savePlayer } from '../auth.mjs';

export default function PlayerOnboarding({ account, onDone }) {
  const [stage, setStage] = useState('checking');
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState({nickname:'',fullName:'',rating:'',birthYear:''});
  const [saving, setSaving] = useState(false);
  const [consent, setConsent] = useState(false);
  const version = useRef(0);
  const pending = useRef(false);
  const done = useRef(onDone); done.current = onDone;
  async function check() {
    const request = ++version.current; setStage('checking'); setError('');
    try {
      const data = await getPlayer();
      if (request !== version.current) return;
      if (data.accountId !== account.id) { done.current(); return; }
      setProfile(data.profile);
      if (data.profile && account.auto) { done.current(); return; }
      setStage(data.profile ? 'existing' : 'consent');
    } catch(e) { if(request === version.current) {setError(e.message);setStage('unavailable');} }
  }
  useEffect(() => { void check(); return () => { ++version.current; }; }, [account.id]);
  function leave() { if(pending.current)return; ++version.current; done.current(); }
  async function submit(event) {
    event.preventDefault(); if(pending.current)return;
    pending.current=true;setSaving(true);setError('');
    const request=++version.current;
    try {
      const data = await savePlayer({...form,consent,expectedUserId:account.id});
      if(request!==version.current)return;
      if(data.accountId!==account.id)throw Error('Аккаунт изменился. Войдите снова.');
      setProfile(data.profile);setStage('saved');
    } catch(e) { if(request===version.current)setError(e.message); }
    finally { pending.current=false;setSaving(false); }
  }
  const field = name => event => setForm(old=>({...old,[name]:event.target.value}));
  return <Dialog open onOpenChange={open=>{if(!open)leave();}}><DialogContent className="dialog-content player-dialog" onEscapeKeyDown={event=>{if(saving)event.preventDefault();}} onPointerDownOutside={event=>{if(saving)event.preventDefault();}}>
    <div className="eyebrow">ПРОФИЛЬ ИГРОКА</div>
    <DialogTitle className="modal-title">{stage==='saved'?'Вы в игре.':stage==='existing'?'Ваш профиль игрока.':'Познакомимся?'}</DialogTitle>
    <DialogDescription className="modal-description">{stage==='existing'||stage==='saved'?'Профиль сохранён в базе игроков PingSpace.':'Добавьте профиль в базу игроков для будущего подбора спаррингов. Это добровольно и не влияет на бронирование.'}</DialogDescription>
    {stage==='checking'&&<p role="status">Проверяем, есть ли ваш профиль в базе…</p>}
    {stage==='unavailable'&&<><p className="error" role="alert">{error}</p><div className="profile-actions"><Button onClick={check}>Повторить проверку</Button><Button variant="outline" onClick={leave}>Продолжить без профиля</Button></div></>}
    {stage==='consent'&&<><p>Связанного с вашим аккаунтом профиля пока нет. Хотите добавить себя в базу игроков?</p><div className="profile-actions"><Button onClick={()=>{setConsent(true);setStage('form');}}>Да, заполнить профиль</Button><Button variant="outline" onClick={leave}>Нет, пропустить</Button></div></>}
    {stage==='form'&&<form className="auth-form" onSubmit={submit}>
      <label htmlFor="player-nickname">Никнейм</label><input id="player-nickname" autoComplete="nickname" minLength={2} maxLength={32} required value={form.nickname} onChange={field('nickname')} disabled={saving}/>
      <label htmlFor="player-name">Имя и фамилия</label><input id="player-name" autoComplete="name" maxLength={150} required value={form.fullName} onChange={field('fullName')} disabled={saving}/>
      <div className="profile-fields"><div><label htmlFor="player-rating">Рейтинг</label><input id="player-rating" type="number" inputMode="numeric" min={0} max={1500} step={1} placeholder="Не знаю" value={form.rating} onChange={field('rating')} disabled={saving}/></div><div><label htmlFor="player-year">Год рождения</label><input id="player-year" type="number" inputMode="numeric" min={1900} max={Number(new Intl.DateTimeFormat('en',{year:'numeric',timeZone:'Europe/Moscow'}).format(new Date()))} step={1} placeholder="Необязательно" value={form.birthYear} onChange={field('birthYear')} disabled={saving}/></div></div>
      <small>Рейтинг — целое число от 0 до 1500. Если он неизвестен, оставьте поле пустым. Дату посещения клуб подтверждает отдельно.</small>
      <label className="profile-consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)} required disabled={saving}/><span>Согласен на сохранение введённых данных в базе игроков PingSpace для будущего подбора спаррингов.</span></label>
      {error&&<p className="error" role="alert">{error}</p>}
      <Button type="submit" className="w-full" disabled={saving||!consent}>{saving?'Сохраняем…':'Сохранить профиль'}</Button>
      <Button variant="ghost" type="button" onClick={leave} disabled={saving}>Пропустить и продолжить</Button>
    </form>}
    {(stage==='saved'||stage==='existing')&&profile&&<><div className="review"><strong>{profile.nickname}</strong><span>{profile.full_name}</span><span>Рейтинг: {profile.rating??'не определён'}</span>{profile.birth_year&&<span>Год рождения: {profile.birth_year}</span>}</div><Button className="w-full" onClick={leave}>Продолжить</Button></>}
  </DialogContent></Dialog>;
}
