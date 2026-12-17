# frozen_string_literal: true

require 'minitest/autorun'
require_relative '../lib/apps_cdn_builds'

class AppsCdnBuildsTest < Minitest::Test
  def build(id, product: 'cloudup-desktop', version: '1-3-0', build_type: 'production', visibility: 'internal')
    {
      'id' => id,
      'class_list' => [
        "post-#{id}", 'a8c_cdn_build', 'status-publish',
        "product-#{product}", "build_type-#{build_type}", "visibility-#{visibility}",
        'platform-mac-silicon', "version-#{version}", 'install_type-full-install'
      ]
    }
  end

  def test_production_builds_keeps_only_this_product_version_and_build_type
    builds = [
      build(1),
      build(2, visibility: 'external'),
      build(3, product: 'wordpress-com-studio'),
      build(4, version: '1-3-0-beta2', build_type: 'beta'),
      build(5, version: '1-3-01')
    ]

    selected = AppsCdnBuilds.production_builds(builds, product: 'Cloudup Desktop', version: '1.3.0')

    assert_equal [1, 2], selected.map { |b| b['id'] }
  end

  def test_internal_ids_skips_builds_already_external
    assert_equal [1], AppsCdnBuilds.internal_ids([build(1), build(2, visibility: 'external')])
  end

  def test_term_classes_match_wordpress_slugs
    assert_equal 'version-1-3-0-beta2', AppsCdnBuilds.term_class(taxonomy: 'version', name: '1.3.0-beta2')
    assert_equal 'product-cloudup-desktop', AppsCdnBuilds.term_class(taxonomy: 'product', name: 'Cloudup Desktop')
  end
end
