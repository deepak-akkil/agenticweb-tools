import { useEffect, useState, type ChangeEvent, type ReactNode } from 'react';
import { TEMPLATE_BACKGROUND_FITS, type DeckTemplate, type TemplateBackgroundFit } from './deckTemplates';
import { prepareBackgroundImage, prepareLogo } from './templateImage';

export type TemplateChange = <K extends keyof DeckTemplate>(key:K,value:DeckTemplate[K])=>void;

const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml';

export function ControlField({label,children}:{label:string;children:ReactNode}) {
  return <label className="deck-template-field"><span>{label}</span>{children}</label>;
}

/** A number input that updates live while the typed value is in range and is clamped when it loses focus. */
export function NumberField({label,value,min,max,step=1,disabled,testId,onCommit}:{
  label:string;value:number;min:number;max:number;step?:number;disabled?:boolean;testId:string;onCommit:(value:number)=>void;
}) {
  const [text,setText]=useState(String(value));
  useEffect(()=>{setText(String(value))},[value]);
  const parse=(raw:string)=>raw.trim()===''?NaN:Number(raw);
  const commit=()=>{
    const parsed=parse(text);
    if(!Number.isFinite(parsed)){setText(String(value));return}
    const next=Math.min(max,Math.max(min,parsed));
    setText(String(next));
    if(next!==value)onCommit(next);
  };
  return <ControlField label={label}>
    <input className="deck-template-input" type="number" inputMode="decimal" min={min} max={max} step={step} value={text} disabled={disabled}
      onChange={event=>{
        setText(event.target.value);
        const parsed=parse(event.target.value);
        if(Number.isFinite(parsed)&&parsed>=min&&parsed<=max)onCommit(parsed);
      }}
      onBlur={commit} onKeyDown={event=>{if(event.key==='Enter')commit()}} data-testid={testId} />
  </ControlField>;
}

type FieldProps = {draft:DeckTemplate;onChange:TemplateChange;onError:(message:string)=>void};

export function BackgroundImageFields({draft,onChange,onError}:FieldProps) {
  const upload=async(event:ChangeEvent<HTMLInputElement>)=>{
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    try {
      onChange('backgroundImage',await prepareBackgroundImage(file));
      onError('');
    } catch(reason) {
      onError(reason instanceof Error?reason.message:`Background image upload failed: ${String(reason)}`);
    }
  };
  return <div className="deck-template-image-fields">
    <ControlField label="Background image">
      <input className="deck-template-file" type="file" accept={IMAGE_ACCEPT} onChange={upload} data-testid="input-template-background-image" />
    </ControlField>
    {draft.backgroundImage&&<>
      <div className="deck-template-logo-preview">
        <img src={draft.backgroundImage} alt="Current template background" />
        <button type="button" onClick={()=>onChange('backgroundImage','')} data-testid="button-template-remove-background">Remove image</button>
      </div>
      <ControlField label="Image fit">
        <select className="deck-template-select" value={draft.backgroundFit}
          onChange={event=>onChange('backgroundFit',event.target.value as TemplateBackgroundFit)} data-testid="select-template-background-fit">
          {TEMPLATE_BACKGROUND_FITS.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </ControlField>
    </>}
    <p className="deck-template-note">The image is placed over the background color. A slide that sets its own background image directly keeps it unless Force uniform styles is on.</p>
  </div>;
}

export function LogoFields({draft,onChange,onError}:FieldProps) {
  const upload=async(event:ChangeEvent<HTMLInputElement>)=>{
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    try {
      onChange('logo',await prepareLogo(file));
      onError('');
    } catch(reason) {
      onError(reason instanceof Error?reason.message:`Logo upload failed: ${String(reason)}`);
    }
  };
  return <>
    <ControlField label="Logo image">
      <input className="deck-template-file" type="file" accept={IMAGE_ACCEPT} onChange={upload} data-testid="input-template-logo" />
    </ControlField>
    {draft.logo&&<div className="deck-template-logo-preview">
      <img src={draft.logo} alt="Current template logo" />
      <button type="button" onClick={()=>onChange('logo','')} data-testid="button-template-remove-logo">Remove logo</button>
    </div>}
  </>;
}
