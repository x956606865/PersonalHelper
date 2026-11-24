import type {PlanStep} from '../../contracts/database';

export function PlanTable({steps}:{steps:PlanStep[]}){
  return <div className="db-scroll"><table aria-label="计划节点">
    <thead><tr>{['计划节点','表','索引','预计行数'].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody>{steps.map((step,i)=><tr key={i}>
      <td style={{paddingInlineStart:12+step.depth*16}}>{step.depth>0 && <span aria-hidden="true">↳ </span>}{step.type}</td>
      <td>{[step.schema,step.relation].filter(Boolean).join('.')||'—'}</td><td>{step.index??'—'}</td><td>{step.rows??'—'}</td>
    </tr>)}</tbody></table></div>;
}
