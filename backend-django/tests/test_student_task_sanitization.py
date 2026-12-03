from apps.core.mock_catalog import sanitize_student_task_text


def test_strips_known_admin_publishing_reminders():
    raw = (
        "You should spend about 20 minutes on this task.\n"
        "Replace every REPLACE placeholder (and attach required images) before publishing.\n"
        "Preview only — students see this after you publish.\n"
        "Task 1 chart, graph, table, map or process diagram — attach before publishing.\n"
        "Summarise the information by selecting and reporting the main features.\n"
        "Write at least 150 words."
    )
    cleaned = sanitize_student_task_text(raw)
    assert cleaned == (
        "You should spend about 20 minutes on this task.\n"
        "Summarise the information by selecting and reporting the main features.\n"
        "Write at least 150 words."
    )


def test_preserves_legitimate_writing_instructions():
    prompt = (
        "You should spend about 40 minutes on this task.\n\n"
        "Some people think governments should publish environmental data online.\n"
        "Discuss both views and give your own opinion.\n"
        "Write at least 250 words."
    )
    assert sanitize_student_task_text(prompt) == prompt
