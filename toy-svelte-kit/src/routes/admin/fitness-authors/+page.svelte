<script lang="ts">
	import { enhance } from "$app/forms";
	import type { SubmitFunction } from "@sveltejs/kit";
	import type { FitnessAuthor } from "$lib";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();
	let pending = $state(false);
	const values = $derived(form && "values" in form ? form.values as Omit<FitnessAuthor, "id"> : undefined);

	const submit: SubmitFunction = () => {
		pending = true;
		return async ({ update }) => {
			try {
				await update();
			} finally {
				pending = false;
			}
		};
	};
</script>

<svelte:head><title>운동 일정 작성자 관리</title></svelte:head>

<section class="author-management">
	<h1>운동 일정 작성자</h1>
	{#if !data.configured}
		<p>작성자 관리 비밀번호가 설정되지 않았습니다.</p>
	{:else if !data.unlocked}
		<form method="POST" action="?/unlock" use:enhance={submit} class="unlock-form">
			<label>
				<span>관리 비밀번호</span>
				<input name="password" type="password" autocomplete="current-password" required />
			</label>
			<button disabled={pending}>{pending ? "확인 중" : "로그인"}</button>
		</form>
	{:else}
		<form method="POST" action="?/add" use:enhance={submit} class="add-form">
			<label>
				<span>이름</span>
				<input name="name" defaultValue={values?.name ?? ""} maxlength="80" required />
			</label>
			<label>
				<span>별명</span>
				<input name="nickname" defaultValue={values?.nickname ?? ""} maxlength="40" required />
			</label>
			<label>
				<span>텔레그램 사용자 ID</span>
				<input name="telegramId" defaultValue={values?.telegramId ?? ""} inputmode="numeric"
					pattern={"[1-9][0-9]{0,15}"} maxlength="16" required />
			</label>
			<button disabled={pending}>{pending ? "추가 중" : "작성자 추가"}</button>
		</form>
	{/if}

	{#if form?.error}
		<p class="error" role="alert">{form.error}</p>
	{:else if form?.message}
		<p class="success" role="status">{form.message}</p>
	{/if}

	{#if data.unlocked}
		<section class="author-list">
			<h2>등록된 작성자</h2>
			{#if data.loadError}
				<p class="error" role="alert">{data.loadError}</p>
			{:else if data.authors.length === 0}
				<p>등록된 작성자가 없습니다.</p>
			{:else}
				<table aria-label="등록된 작성자">
					<thead><tr><th scope="col">별명</th><th scope="col">이름</th><th scope="col">텔레그램 ID</th></tr></thead>
					<tbody>
						{#each data.authors as author (author.id)}
							<tr><th scope="row">{author.nickname}</th><td>{author.name}</td><td>{author.telegramId}</td></tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</section>
	{/if}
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

	form { display: grid; gap: 12px; align-items: end; margin-top: 20px; }
	.add-form { grid-template-columns: 1fr 1fr 1.2fr auto; }
	.unlock-form { grid-template-columns: minmax(0, 320px) auto; justify-content: start; }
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
	input:focus-visible, button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

	.author-list { margin-top: 24px; padding-top: 20px; border-top: 1px solid var(--line); }
	table { width: 100%; table-layout: fixed; margin-top: 12px; border-collapse: collapse; font-size: 0.875rem; }
	th, td { padding: 10px 8px; border-bottom: 1px solid var(--line); text-align: left; overflow-wrap: anywhere; }
	tr > :last-child { width: 42%; text-align: right; font-variant-numeric: tabular-nums; }
	thead { color: var(--muted); }

	@media (max-width: 800px) {
		.add-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}

	@media (max-width: 480px) {
		.add-form, .unlock-form { grid-template-columns: minmax(0, 1fr); }
		th, td { padding-inline: 4px; }
	}
</style>
