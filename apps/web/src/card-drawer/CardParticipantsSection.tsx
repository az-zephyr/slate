import { type CardParticipant, driverLabels } from '@slate/contracts';
import { GitBranch, StopCircle } from 'lucide-react';
import { ActorMark, shouldShowDriverBadge } from '../BrandMarks';

interface CardParticipantsSectionProps {
  participants: CardParticipant[];
  pending: boolean;
  onStopAgent: (agentId: string) => Promise<void>;
}

export function CardParticipantsSection({ participants, pending, onStopAgent }: CardParticipantsSectionProps) {
  if (participants.length === 0) return null;

  return (
    <section className="clean-section">
      <div className="section-row">
        <h3>协作者 ({participants.length})</h3>
      </div>
      <div className="participant-list">
        {participants.map(p => {
          const isFailed = !p.processing && p.lastOutcome === 'failed';
          const isNoWrite = !p.processing && p.lastOutcome === 'no_write';
          const isStopped = !p.processing && (p.state === 'paused' || p.lastOutcome === 'stopped');
          const rowTone = p.processing ? 'is-running' : isFailed ? 'is-failed' : isNoWrite ? 'is-no-write' : '';
          const dotClass = p.processing
            ? 'pulse-dot'
            : isFailed
              ? 'dot danger'
              : isNoWrite || p.state === 'paused'
                ? 'dot warning'
                : 'dot muted';
          const activityLabel = p.processing
            ? p.activityText || '正在执行…'
            : isFailed
              ? p.lastOutcomeSummary
                ? `上轮执行失败：${p.lastOutcomeSummary}`
                : '上轮执行失败'
              : isNoWrite
                ? '上轮未写入卡片'
                : isStopped
                  ? p.lastOutcomeSummary || p.activityText || '已停止'
                  : '空闲';
          const activityTooltip =
            !p.processing && (isFailed || isNoWrite || isStopped)
              ? p.lastOutcomeSummary || (isNoWrite ? '执行已结束但未写入更新，可重新 @ 重试' : undefined)
              : undefined;

          return (
            <div key={p.agentId} className={`participant-row ${rowTone}`}>
              <div className="participant-left">
                <span className={dotClass} />
                <ActorMark variant={p.driver} size="sm" />
                <strong>{p.agentName}</strong>
                {shouldShowDriverBadge(p.agentName, p.driver) && (
                  <span className="driver-badge xs">{driverLabels[p.driver]}</span>
                )}
                <span
                  className={`participant-activity${isFailed ? ' is-failed' : isNoWrite ? ' is-no-write' : ''}${activityTooltip ? ' has-tooltip' : ''}`}
                  {...(activityTooltip ? { 'data-tooltip': activityTooltip } : {})}
                >
                  {activityLabel}
                </span>
              </div>
              <div className="participant-right">
                {p.branch && (
                  <span className="branch-chip has-tooltip" data-tooltip={p.workDir ?? p.branch}>
                    <GitBranch size={11} /> {p.branch}
                  </span>
                )}
                {p.processing && (
                  <button
                    type="button"
                    className="btn ghost xs danger has-tooltip tooltip-right"
                    data-tooltip="中止该 Agent 本轮执行"
                    disabled={pending}
                    onClick={() => void onStopAgent(p.agentId)}
                  >
                    <StopCircle size={12} /> 停止
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
