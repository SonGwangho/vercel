<script lang="ts">
	import { enhance } from "$app/forms";
	import type { SubmitFunction } from "@sveltejs/kit";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();
	let pending = $state(false);
	const editingAuthor = $derived(data.editingAuthor);
	const values = $derived(form?.values ?? editingAuthor);

	const submit: SubmitFunction = () => {
		const editing = Boolean(editingAuthor);
		pending = true;
		return async ({ update }) => {
			try {
				await update({ reset: !editing });
			} finally {
				pending = false;
			}
		};
	};
</script>

<svelte:head><title>운동 일정 작성자 관리</title></svelte:head>

<section class="author-management">
	<h1>운동 일정 작성자</h1>
	{#key editingAuthor?.id}
		<form id="author-form" method="POST" action={editingAuthor ? `?/update&edit=${editingAuthor.id}` : "?/add"}
			use:enhance={submit}>
			{#if editingAuthor}
				<input type="hidden" name="id" value={editingAuthor.id} />
				<div class="edit-heading">
					<h2>작성자 수정</h2>
					<a class="secondary-action" href="?">취소</a>
				</div>
			{/if}
			<label>
				<span>이름</span>
				<input name="name" value={values?.name} maxlength="80" required disabled={pending} />
			</label>
			<label>
				<span>별명</span>
				<input name="nickname" value={values?.nickname} maxlength="40" required disabled={pending} />
			</label>
			<label>
				<span>텔레그램 사용자 ID</span>
				<input name="telegramId" value={values?.telegramId} inputmode="numeric"
					pattern={"[1-9][0-9]{0,15}"} maxlength="16" required disabled={pending} />
			</label>
			<button disabled={pending}>{pending ? "저장 중" : editingAuthor ? "수정 저장" : "작성자 추가"}</button>
		</form>
	{/key}

	{#if form?.error}
		<p class="error" role="alert">{form.error}</p>
	{:else if form?.message}
		<p class="success" role="status">{form.message}</p>
	{/if}

	<section class="author-list">
		<h2>등록된 작성자</h2>
		{#if data.loadError}
			<p class="error" role="alert">{data.loadError}</p>
		{:else if data.authors.length === 0}
			<p>등록된 작성자가 없습니다.</p>
		{:else}
			<table aria-label="등록된 작성자">
				<thead>
					<tr><th scope="col">별명</th><th scope="col">이름</th><th scope="col" class="telegram-id">텔레그램 ID</th><th scope="col" class="edit-cell">관리</th></tr>
				</thead>
				<tbody>
					{#each data.authors as author (author.id)}
						<tr class:editing={author.id === editingAuthor?.id}>
							<th scope="row">{author.nickname}</th>
							<td>{author.name}</td>
							<td class="telegram-id">{author.telegramId}</td>
							<td class="edit-cell">
								<a class="secondary-action" href={`?edit=${author.id}#author-form`} aria-label={`${author.nickname} 수정`}>수정</a>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>
</section>

<style>
	.author-management {
		max-width: var(--content-narrow);
		padding: clamp(16px, 3vw, 28px);
		border-radius: var(--panel-radius);
		background: var(--surface);
	}

	h1, h2 { margin: 0; color: var(--text-strong); line-height: 1.25; }
	h1 { font-size: 1.5rem; }
	h2 { font-size: 1.125rem; }
	p { margin: 12px 0 0; color: var(--muted); }
	.error { color: var(--danger); }
	.success { color: var(--success); }

	form { display: grid; grid-template-columns: 1fr 1fr 1.2fr auto; gap: 12px; align-items: end; margin-top: 20px; }
	.edit-heading { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; }
	label { display: grid; min-width: 0; gap: 6px; font-size: 0.875rem; font-weight: 600; }

	input, button {
		min-height: 44px;
		padding: 8px 12px;
		border: 1px solid var(--line-strong);
		border-radius: var(--control-radius);
		font: inherit;
	}

	input { width: 100%; background: var(--surface); color: var(--text-strong); }
	button { border-color: var(--brand); background: var(--brand); color: var(--on-brand); font-weight: 650; cursor: pointer; }
	button:disabled { opacity: 0.7; cursor: wait; }
	.secondary-action {
		display: inline-flex;
		justify-content: center;
		align-items: center;
		min-width: 44px;
		min-height: 44px;
		border-radius: var(--control-radius);
		color: var(--brand-strong);
		font-size: 0.875rem;
		font-weight: 650;
	}
	.secondary-action:hover { background: var(--surface-strong); }
	input:focus-visible, button:focus-visible, .secondary-action:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

	.author-list { margin-top: 24px; padding-top: 20px; border-top: 1px solid var(--line); }
	table { width: 100%; table-layout: fixed; margin-top: 12px; border-collapse: collapse; font-size: 0.875rem; }
	th, td { padding: 10px 8px; border-bottom: 1px solid var(--line); text-align: left; overflow-wrap: anywhere; }
	.telegram-id { width: 36%; text-align: right; font-variant-numeric: tabular-nums; }
	.edit-cell { width: 58px; padding-block: 0; text-align: right; }
	thead .edit-cell { padding-block: 10px; }
	tr.editing { background: var(--surface-muted); }
	thead { color: var(--muted); }

	@media (max-width: 800px) {
		form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}

	@media (max-width: 480px) {
		form { grid-template-columns: minmax(0, 1fr); }
		th, td { padding-inline: 4px; }
	}
</style>
